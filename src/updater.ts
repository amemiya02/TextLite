// Update check and install. The download is verified against the signing key
// built into the app before anything is installed.

import { backend, type AvailableUpdate } from "./core/backend";
import { errorMessage } from "./core/util";
import { workspace } from "./core/workspace";
import { progressToast, toast } from "./ui/dialogs";

const RELEASES_URL = "https://github.com/amemiya02/TextLite/releases/latest";

/** Platforms (as reported by the backend) whose releases carry no signed update package yet. */
const NO_UPDATE_FEED = new Set(["macos", "linux"]);

let busy = false;

/**
 * Looks for a newer release. A manual check always reports its result; an
 * automatic one only speaks up when there is an update.
 */
export async function checkForUpdates(manual: boolean): Promise<void> {
  if (busy) {
    if (manual) toast("An update check is already running.");
    return;
  }
  busy = true;
  try {
    const info = await backend.appInfo();
    if (NO_UPDATE_FEED.has(info.os)) {
      if (manual) {
        toast("In-app updates are not available on this platform yet. New versions are on the releases page.", {
          actions: [{ label: "Open Releases Page", run: () => backend.openExternal(RELEASES_URL) }],
        });
      }
      return;
    }
    const update = await backend.checkForUpdate();
    if (update) {
      offer(update);
    } else if (manual) {
      toast(`TextLite ${info.version} is the latest version.`, { type: "success" });
    }
  } catch (e) {
    console.warn("update check failed", e);
    if (manual) {
      toast(`Could not check for updates: ${errorMessage(e)}`, {
        type: "error",
        actions: [{ label: "Open Releases Page", run: () => backend.openExternal(RELEASES_URL) }],
      });
    }
  } finally {
    busy = false;
  }
}

function offer(update: AvailableUpdate): void {
  toast(`TextLite ${update.version} is available. You have ${update.currentVersion}.`, {
    actions: [
      { label: "Install and Restart", run: () => install(update) },
      {
        label: "Release Notes",
        run: () => {
          void backend.openExternal(RELEASES_URL);
          offer(update);
        },
      },
    ],
  });
}

async function install(update: AvailableUpdate): Promise<void> {
  if (busy) return;
  busy = true;
  const label = `Downloading TextLite ${update.version}…`;
  const progress = progressToast(label);
  try {
    await update.download(({ downloaded, total }) => {
      progress.update(
        total
          ? `${label} ${Math.min(100, Math.round((downloaded / total) * 100))}%`
          : `${label} ${(downloaded / 1048576).toFixed(1)} MB`,
      );
    });
    // Installing ends this process on Windows, so unsaved work is stored first
    // and comes back after the restart.
    progress.update("Update downloaded. Preparing to restart…");
    if (!(await workspace.prepareRestart())) {
      progress.close();
      void update.dispose();
      toast(
        "The update was not installed because your unsaved changes could not be stored for the restart. Save your files, then use Help > Check for Updates.",
        { type: "warning", timeout: 0 },
      );
      return;
    }
    progress.update(`Installing TextLite ${update.version}…`);
    await update.installAndRestart();
  } catch (e) {
    console.error("update failed", e);
    progress.close();
    void update.dispose();
    toast(`The update could not be installed: ${errorMessage(e)}`, {
      type: "error",
      actions: [{ label: "Download Manually", run: () => backend.openExternal(RELEASES_URL) }],
    });
  } finally {
    busy = false;
  }
}
