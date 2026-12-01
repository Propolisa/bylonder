// Opens the changelog (Splash Screen > Changelog). Loads its code and the commit list on first use.
import { openDialog } from "../dialog.js";

export const openChangelog = () => openDialog(() => import("./ChangelogDialog.vue"));
