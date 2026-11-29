---
id: project-files
title: Project Files
summary: A project's files in the code editor's Explorer and Blender's File Browser, kept in one .blend on disk, a folder on disk or the browser's storage, where the .blend, the code and the content are plain files other tools can edit.
expect: The first save asks where to keep files. Open a .blend on disk or save as a new one, and Ctrl S writes to it. A folder or the browser's storage shows its .blend files in Blender's File Browser to open or save one; cancelling changes nothing. Files dropped on the app open (a .blend offers Open, Link and Append) or go to Blender's importers. The top bar shows where files are kept, the file's name (click to rename) and whether it is saved. Blender's File Browser opens and saves inside that place for Open, Save As, Link, Append, Import and Export, and Auto Save with File > Recover works as in Blender. Files and folders on disk need Chromium's File System Access API; elsewhere files stay in the browser.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/files/blend/save_load.html
example: project-files
thumbnail: project-files/thumbnail.png
media:
  - project-files/explorer.gif
  - project-files/open-folder.png
  - project-files/file-browser.png
  - project-files/outside-edit.gif
ui:
  - TOPBAR_MT_file
  - TOPBAR_MT_file_recover
  - FILEBROWSER_PT*
operators:
  - wm.save_mainfile
  - wm.save_as_mainfile
  - wm.open_mainfile
  - wm.recover_last_session
  - wm.recover_auto_save
  - file.find_missing_files
code:
  - src/workspace/place.js
  - src/workspace/storage/FileTitle.vue
  - src/workspace/storage/StoragePrompt.vue
  - src/workspace/storage/DropZone.vue
  - src/workspace/blend-file.js
  - src/workspace/recovery.js
  - src/windowmanager/wm-place.js
  - src/windowmanager/wm-place-ops.js
  - src/windowmanager/wm-autosave.js
  - src/windowmanager/wm-fileselect.js
  - src/workspace/opfs.js
  - src/workspace/folder-repository.js
  - src/workspace/external-files.js
  - src/blenkernel/bpath.js
  - src/editors/interface/components/MissingFilesDialog.vue
  - src/workspace/repository.js
  - src/workspace/explorer/FileTree.vue
  - src/workspace/explorer/file-tree.js
  - src/workspace/app.js
tests:
  - tests/folder-repository.test.js
  - tests/file-tree.test.js
  - tests/repository.test.js
  - tests/menu-icon-fallback.test.js
  - tests/external-files-wasm.test.js
  - tests/e2e/prod.mjs
  - tests/e2e/smoke.mjs
limits:
  - Files and folders on disk need the File System Access API, which Chromium browsers have; elsewhere projects stay in the browser's storage.
  - A .blend on disk keeps its project's code and settings in the browser's storage; the file holds the scene.
  - Saving into an empty folder copies the open project's files there too.
  - Browser storage lists only projects with a saved scene as .blend files.
  - Dropped models are imported with the importer's default options, without its options dialog. A dropped image becomes an Image Empty. glTF has no importer yet, so a dropped .gltf or .glb is only kept.
  - A new file (File > New, an example) has no place until its first save, which asks where as Save As does.
  - Blender's File Browser shows the place's top folder as / under Volumes, not by its name, and shows no file dates.
  - File > Open of a .blend in browser storage opens it as a project of its own; in a folder it becomes the folder's .blend.
  - Recover opens the recovered scene into the open project, unsaved: File > Save keeps it.
  - quit.blend is written when the page is hidden or left, which a closing browser may cut short.
  - A folder keeps no versions of its own; History lists none, and git or another tool keeps them.
  - The browser asks again for a folder's permission after a reload: the top bar's place icon asks for it with one click.
  - Edits made outside the app show when the page regains focus; Chromium's FileSystemObserver reports them sooner where it has it.
  - A folder holds the active scene as its .blend; the project's other scenes are kept in .bylonder/state.json.
  - Renames do not rewrite import statements.
  - Find Missing Files matches by file name and the folders above it; a sequence's frames and a movie are found by their first file only.
  - Files that stay missing show as Blender shows them (pink textures); File > External Data > Find Missing Files asks again.
---
# Project Files

A project is its files: the entry `index.js`, modules in folders such as `src/`, content such as text in `content/`,
and its scene. The code editor's Explorer shows them as VS Code's does, and Blender's File Browser shows them for
File > Open, Save As, Link, Append, Import and Export.

Where they are kept is asked the first time it matters: at the first save, or when a File Browser opens. A folder on
disk suits big projects with external resources and linked libraries: choose one, or create one in the picker, and
everything is stored there. Avoid giving access to huge or private folders such as your home or Documents. The folder
holds the project's files as they are, its scene as a .blend (File > Save writes it, as desktop Blender's does) and
`bylonder.json`, the project's settings, so it works with git and any editor. Without a folder the files stay in the
browser's storage; Upload Folder copies a folder from disk in when it fits the free space.

The top bar shows the open file: an icon for where it lives (its tooltip names the place, a click offers Download .blend
in browser storage and Where to Keep Files), its name (a click renames it) and a dot that is green when saved, orange
with unsaved changes, blue while saving and red when a save failed. After a reload the browser asks again for a
folder's permission; the icon then asks for it with one click.

File > Save (Ctrl S) writes the project's files and its scene; the dot shows unsaved changes until then. Preferences >
Save & Load > Auto Save writes a recovery file once edits pause for Bylonder's Idle Delay (5 seconds by default) and
no tool runs, or after Blender's Timer (Minutes) while edits go on, named as Blender names it,
`<name>_<pid>_autosave.blend`, and leaving the page writes `quit.blend`, both in a recovery folder of the place
(`.bylonder/recovery/` in a folder), never over the project's own file. File > Recover > Last Session and Auto Save
open them.

A .blend from desktop Blender often uses files beside it: textures, sounds, fonts, linked libraries. When one opens
without them, Find Missing Files asks for the folder that holds them, picked or dropped on the dialog. Bylonder
searches the folder and its subfolders once, copies every file it finds into the project where the .blend expects it,
and opens the scene again with them. The project remembers the folder, so the next time it looks there first. The
.blend's own paths are not changed, and its files stay external when Bylonder saves it. File > External Data > Find
Missing Files opens the dialog at any time.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=project-files)

The demo, Project Files, is a café counter and a cup built by `index.js` with its module in `src/` and a text in
`content/`.

## Steps

1. **Work in the Explorer.** Window > Toggle Project Code shows the code beside the scene. In the Explorer, New Folder
   and New File (its header's buttons, or the right-click menu) name the new item in place; F2 renames, Delete
   deletes, a drag moves a file or folder, and the arrow keys walk the tree and open and close folders. A file with
   unsaved changes shows a dot in the tree and in its tab.

   ![New folder, new file, rename, drag and the right-click menu](../media/features/project-files/explorer.gif)

2. **Choose a folder.** Folder, when asked where to keep files or from the top bar's place icon (Where to Keep
   Files), picks a folder on disk and opens Blender's File Browser in it: open one of its .blend files, or Save As one
   when it has none. An empty folder takes the open project's files too. Cancel leaves everything as it was. The top bar shows the folder's icon, and File > Save (Ctrl S) writes the .blend and every changed file,
   while Ctrl S in the code editor writes its file.

   ![The top bar after choosing a folder](../media/features/project-files/open-folder.png)

3. **Save and open in the folder.** File > Save As opens Blender's File Browser in the folder; Save As writes the .blend
   there. File > Open, Link and Append browse the same folder, and From Disk brings in a file from elsewhere.

   ![Blender's File Browser over the folder](../media/features/project-files/file-browser.png)

4. **Edit outside the app.** Change a file in the folder with any other tool. When the page has the focus again, the
   Explorer and the code editor show the change; a file with unsaved edits in the app keeps them, and a changed .blend
   opens the project again.

   ![A file changed on disk shows in the app](../media/features/project-files/outside-edit.gif)

## Project files

- [index.js](../../examples/project-files/index.js): builds the scene from its module.
- [src/counter.js](../../examples/project-files/src/counter.js): the counter and the cup.
- [content/menu.txt](../../examples/project-files/content/menu.txt): a text the project keeps.
- Recorded by [record-project-files.mjs](../../tools/docs/record-project-files.mjs).
