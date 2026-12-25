import { menuButton, openMenu, reopenBarMenu } from '../editors/interface/menu.js';
import { registerOperators, kw } from '../windowmanager/wm-operators.js';
import { iconEl, iconButton, iconStyle } from '../editors/interface/icon.js';
import { fitText } from '../editors/interface/text-width.js';
import { fullDate, timeAgo } from './relative-time.js';
import { listedDemoFiles, openDemoFile, openFromUrl } from './demo-files.js';
import { GENERAL } from './examples.js';
import { OWN_SCREENS, fileScreenName, workspaceId } from '../editors/screen/file-screen.js';
import { blenderOnly, onBlenderOnly } from '../windowmanager/blender-only.js';
import templates from '../editors/screen/screens.json' with { type: 'json' };

export function mountTopbar({ dock, send, sceneTopbar, examples, openExample, newProject, recentProjects, openProject, openBlend, openFile, saveAs, findMissingFiles, recoverLastSession, recoverAutoSave, sceneWindow, workspacesChanged, workspaceShown }) {
  const $ = id => document.getElementById(id);
  const click = id => () => $(id).click();
  const bar = $('appbar');
  const menus = $('topbar-menus');
  const autoRun = $('auto-run');
  // The workspaces (examples.js GENERAL by default), each opening the screen the scene's window has by its id
  // (docs/blender-boundary.md, Workspaces), or Layout's where it has none; one with areas (a .blend's, or an added
  // template's) has a screen of them (file-screen.js).
  const workspacesOf = (list) => list.map(([name, mode, overlay = {}, areas, show_statusbar = true]) => ({ id: workspaceId(name), name, mode, overlay, areas, show_statusbar,
    screen: areas?.length ? fileScreenName(name, areas) : workspaceId(name) }));
  let workspaces = workspacesOf(GENERAL);
  const isOwn = (id) => OWN_SCREENS.some(({ name }) => workspaceId(name) === id);
  let selected = 'layout';
  const current = () => selected;
  const screen = () => workspaces.find((w) => w.id === selected).screen;
  // The workspace's id and name, the overlay settings its 3D View starts with, its file screen's areas and whether it
  // shows the status bar.
  const workspace = () => { const { id, name, overlay, areas, show_statusbar } = workspaces.find((w) => w.id === selected); return { id, name, overlay, areas, show_statusbar }; };
  const sendScreen = (mode) => send('screen', { screen: screen(), workspace: workspace(), mode });
  // As ED_workspace_change: the workspace's object mode where it differs from the last one's.
  const setWorkspace = id => {
    const mode = (w) => workspaces.find((x) => x.id === w).mode, previous = selected, changed = mode(id) !== mode(previous);
    selected = id;
    if (dock.maximized !== 'scene') dock.maximize('scene');
    sendScreen(changed ? mode(id) : null);
    sync();
    workspaceShown(id, previous);
  };
  const recent = [];
  // Bylonder's projects, by name.
  const openProjects = () => Promise.resolve().then(recentProjects).then((projects) => openMenu(projects.map((p) => ({ label: p.name, icon: 'file_blend', run: () => openProject(p.id) })), { x: innerWidth / 2 - 100, y: 60 }, 'Open'));
  // Recent projects for Open Recent, read when the menus open: the app makes its project repository after the topbar.
  const refreshRecent = () => Promise.resolve().then(recentProjects).then((projects) => recent.splice(0, Infinity, ...projects.slice(0, 10)), () => {});
  const url = (href) => () => open(href, '_blank', 'noopener');
  const blenderDocs = 'https://docs.blender.org/';
  const URL_PRESETS = { MANUAL: blenderDocs + 'manual/en/latest/', API: blenderDocs + 'api/current/', RELEASE_NOTES: 'https://developer.blender.org/docs/release_notes/' };
  const ids = () => workspaces.map((w) => w.id);
  // Help > Reset App: asked in the app's own dialog (reset.js), which keeps the projects unless told otherwise.
  const confirmReset = () => import('./reset.js').then((m) => m.confirmReset());
  // A menu's entries while Blender's module cannot lay them out (it stopped on an error).
  const recovery = [{ label: 'Reload', icon: 'file_refresh', run: () => location.reload() }, { label: 'Reset App...', icon: 'error', run: confirmReset }];
  // File > Export: the scene window asks for its options (io_scene_babylon/export-dialog.js), then writes.
  const exportAs = (format, title) => send('export', { format, title });
  const TAB = 'Links open in a browser tab';
  const operators = {
    'wm.read_homefile': { keys: () => 'Ctrl N', run: ({ app_template: name = '' }) => (name ? openExample(examples.find((e) => e.title === name)) : click('new-project')()) },
    // A recent project by id, else the Open dialog: a .blend on disk, or one in a folder or browser storage chosen in
    // Blender's File Browser (StoragePrompt.vue).
    'wm.open_mainfile': { keys: () => 'Ctrl O', run: ({ filepath }) => (filepath ? openProject(filepath) : openFile()) },
    'wm.save_mainfile': { keys: () => 'Ctrl S', run: click('checkpoint') },
    // Save As: where the file goes from now on (a new .blend, a folder or browser storage, StoragePrompt.vue). Save Copy:
    // a .blend of the scene from Blender's writer, named in Blender's File Browser over the place, else downloaded.
    'wm.save_as_mainfile': { keys: ({ copy }) => (copy ? undefined : 'Shift Ctrl S'), run: ({ copy }) => (copy ? sceneWindow()?.invokeBlender('bylonder.save_as_mainfile') ?? send('save-blend') : saveAs()) },
    // File > Recover, from the place's recovery area (workspace/recovery.js).
    'wm.recover_last_session': { run: () => recoverLastSession() },
    'wm.recover_auto_save': { run: () => recoverAutoSave() },
    // File > External Data > Find Missing Files: one folder, picked or dropped, searched for every missing file.
    'file.find_missing_files': { reason: 'A browser reads only the folder the user gives it', run: () => findMissingFiles() },
    'ed.undo': { keys: () => 'Ctrl Z', run: () => send('invoke', 'ed.undo') },
    'ed.redo': { keys: () => 'Shift Ctrl Z', run: () => send('invoke', 'ed.redo') },
    'screen.userpref_show': { run: () => send('invoke', 'screen.userpref_show') },
    'render.render': { keys: ({ animation }) => (animation ? 'Ctrl F12' : 'F12'), run: ({ animation }) => send('render', animation ? 'animation' : 'image') },
    'render.view_show': { keys: () => 'F11', run: () => send('render', 'view') },
    'screen.workspace_cycle': { run: ({ direction }) => setWorkspace(ids()[(ids().indexOf(current()) + (direction === 'PREV' ? ids().length - 1 : 1)) % ids().length]) },
    'wm.window_fullscreen_toggle': { run: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()) },
    'wm.splash': { run: () => splash() },
    'wm.url_open_preset': { reason: TAB, supports: ({ type }) => type in URL_PRESETS, run: ({ type }) => url(URL_PRESETS[type])() },
    'wm.url_open': { reason: TAB, run: ({ url: href }) => url(href)() },
    'bylonder.project_share': { run: click('share-project') },
    'bylonder.project_import': { run: click('import') },
    'bylonder.project_export': { run: click('export') },
    'bylonder.export_babylon': { run: () => exportAs('babylon', 'Export Babylon') },
    'bylonder.export_js': { run: () => exportAs('js', 'Export JavaScript') },
    'bylonder.export_js_live': { run: () => exportAs('js-live', 'Export JavaScript, Live Modifiers') },
    'bylonder.app_source': { run: click('app-source') },
    'bylonder.run': { keys: () => 'Ctrl Enter', run: click('run') },
    'bylonder.stop': { run: click('stop') },
    'bylonder.render_settings': { run: click('render-settings') },
    'bylonder.areas_arrange': { run: () => dock.openMenu() },
    // The project's code (Monaco, files and the browser console's output) beside the scene, as an add-on's workbench.
    'bylonder.project_code': { run: () => { if (dock.maximized === 'scene') { dock.maximize('scene'); dock.show('code'); } else dock.maximize('scene'); } },
    'bylonder.layout_reset': { run: () => dock.reset() },
    'bylonder.auto_run_toggle': { run: () => { autoRun.checked = !autoRun.checked; autoRun.dispatchEvent(new Event('change')); } },
    'bylonder.docs': { run: url(import.meta.env.BASE_URL + 'docs.html') },
    'bylonder.babylon_docs': { run: url('https://doc.babylonjs.com/') },
    // Deletes every project and setting the app keeps in this browser, once the user confirms, and restarts clean; after
    // the operator returns, as the scene window it runs in goes.
    'bylonder.app_reset': { run: () => confirmReset() },
  };
  registerOperators(operators);
  // Bylonder's entries in Blender's menus, as an add-on's (Menu.append); its settings as check entries.
  const op = (layout, idname, text, icon) => layout.operator(idname, kw({ text, ...(icon === 'BYLONDER' ? { icon_value: scene().bylonderIcon() } : icon && { icon }) }));
  const check = (layout, idname, text, on) => op(layout, idname, text, on ? 'CHECKBOX_HLT' : 'CHECKBOX_DEHLT');
  const extensions = [
    ['TOPBAR_MT_file', 'append', ({ layout }) => { layout.separator(); op(layout, 'bylonder.project_share', 'Share Project Link...'); op(layout, 'bylonder.app_source', 'Download App Source'); }],
    // Open Recent lists the recent projects, as Blender's lists its recent files.
    ['TOPBAR_MT_file_open_recent', 'append', ({ layout }) => { for (const project of recent) op(layout, 'wm.open_mainfile', project.name, 'FILE_BLEND').filepath = project.id; }, { addition: false }],
    ['TOPBAR_MT_file_import', 'append', ({ layout }) => op(layout, 'bylonder.project_import', 'Project ZIP (.zip)')],
    ['TOPBAR_MT_file_export', 'append', ({ layout }) => { op(layout, 'bylonder.export_babylon', 'Babylon (.babylon)'); op(layout, 'bylonder.export_js', 'JavaScript (.zip)'); op(layout, 'bylonder.export_js_live', 'JavaScript, Live Modifiers (.zip)'); op(layout, 'bylonder.project_export', 'Project ZIP (.zip)'); }],
    ['TOPBAR_MT_render', 'prepend', ({ layout }) => { op(layout, 'bylonder.run', 'Run'); op(layout, 'bylonder.stop', 'Stop'); check(layout, 'bylonder.auto_run_toggle', 'Auto-run', autoRun.checked); layout.separator(); }],
    ['TOPBAR_MT_render', 'append', ({ layout }) => { layout.separator(); op(layout, 'bylonder.render_settings', 'Viewport Resolution...'); }],
    ['TOPBAR_MT_window', 'append', ({ layout }) => { layout.separator(); op(layout, 'bylonder.project_code', 'Toggle Project Code'); op(layout, 'bylonder.areas_arrange', 'Arrange Areas...'); op(layout, 'bylonder.layout_reset', 'Reset Layout'); }],
    ['TOPBAR_MT_help', 'append', ({ layout }) => { layout.separator(); layout.operator('wm.splash'); layout.separator(); op(layout, 'bylonder.docs', 'Bylonder Documentation'); op(layout, 'bylonder.babylon_docs', 'Babylon.js Documentation'); layout.separator(); op(layout, 'bylonder.app_reset', 'Reset App...'); }],
  ];
  // Blender's menus, laid out in the scene window, where Main is (editors/space_topbar/topbar-area.js,
  // `sceneTopbar()`): each scene window gets Bylonder's operators and entries once, and the bar its menus from the
  // first that runs (connect()).
  const hosted = new WeakSet();
  // The examples Blender has as application templates.
  const titleOf = ({ title }) => title, isBlenders = ({ template, title }) => template && title.replaceAll(' ', '_') in templates;
  const scene = () => {
    const topbarArea = sceneTopbar();
    if (topbarArea && !hosted.has(topbarArea)) {
      hosted.add(topbarArea);
      topbarArea.onEdit(() => {
        workspaces.find((w) => w.id === selected).show_statusbar = topbarArea.statusbar;
        sync();
      });
      topbarArea.host(operators, extensions, examples.filter(isBlenders).map(titleOf), examples.filter((example) => !isBlenders(example)).map(titleOf));
    }
    return topbarArea;
  };
  // The application menu's icon: Blender's where the interface is Blender's alone (Blender Only), whose tabs leave
  // Bylonder's workspaces out, and whose window is the scene's alone, the project's code beside it put away meanwhile.
  const LOGO = 'TOPBAR_MT_blender', logo = () => (blenderOnly() ? 'blender' : 'bylonder');
  const showPlain = () => {
    Object.assign(menus.querySelector(`[data-blender="${LOGO}"] .bl-icon`)?.style ?? {}, iconStyle(logo()));
    const shown = blenderOnly() && isOwn(selected) && workspaces.find(({ id }) => !isOwn(id));
    if (shown) setWorkspace(shown.id);
    if (blenderOnly() ? dock.maximized !== 'scene' : codePutAway) { codePutAway = blenderOnly(); dock.maximize('scene'); }
  };
  let codePutAway = false;
  showPlain();
  onBlenderOnly(showPlain);
  // The first workspace's object mode, entered once the project's scene runs (ED_workspace_change on opening a file).
  let entering = null;
  // Whether a menu opened while the scene loads: it shows that, and its entries once the scene runs.
  let waiting = false;
  const connect = () => {
    // Also where the bar has its menus: each scene window (another file's) runs the bar's operators from its keys.
    const area = scene();
    if (!area) return;
    if (entering) { sendScreen(entering); entering = null; }
    if (menus.childElementCount) return;
    for (const { label, menu } of area.bar()) {
      const items = () => {
        refreshRecent();
        waiting = !scene();
        if (waiting) return [{ heading: 'Loading the scene...' }];
        try { return scene().items(menu); } catch (error) { queueMicrotask(() => { throw error; }); return recovery; }
      };
      menus.append(menuButton(menu === LOGO ? '' : label, items, { blender: menu, icon: menu === LOGO ? logo() : undefined }));
    }
    bar.querySelector('.bl-logo')?.remove();
  };
  const connected = () => {
    connect();
    if (waiting && scene()) { waiting = false; reopenBarMenu(); }
  };
  const tabs = $('workspace-tabs');
  // Blender's Add Workspace: the startup file's workspaces and the application templates' (screens.json), each added after
  // the others with the screen it has there and shown.
  const addWorkspace = ({ name, object_mode: mode, areas, show_statusbar }) => {
    const names = workspaces.map((w) => w.name), numbered = (n) => (n ? `${name}.${String(n).padStart(3, '0')}` : name);
    let n = 0;
    while (names.includes(numbered(n))) n++;
    const before = workspaces.find((w) => w.id === selected).mode, list = [...listed, [numbered(n), mode, {}, areas, show_statusbar]];
    workspacesChanged(list, numbered(n));
    setWorkspaces(list, numbered(n));
    entering = null;
    if (dock.maximized !== 'scene') dock.maximize('scene');
    sendScreen(mode === before ? null : mode);
  };
  const addButton = iconButton('add', 'Add Workspace', (e) => openMenu(Object.entries(templates).map(([template, list]) => ({
    label: template.replaceAll('_', ' '), icon: 'workspace', items: () => list.map((workspace) => ({ label: workspace.name, run: () => addWorkspace(workspace) })),
  })), e.currentTarget, 'Add Workspace'));
  let listed = GENERAL;
  // The project's workspaces ([name, object mode, overlay, file screen areas] entries, General's by default), the one
  // named `active` active, else the first.
  const setWorkspaces = (list = GENERAL, active) => {
    listed = list;
    workspaces = workspacesOf(list);
    tabs.replaceChildren(...workspaces.map(({ id, name }) => {
      const tab = Object.assign(document.createElement('button'), { type: 'button', onclick: () => setWorkspace(id) });
      tab.append(fitText(Object.assign(document.createElement('span'), { textContent: name })));
      tab.dataset.workspace = id;
      tab.toggleAttribute('data-bylonder', isOwn(id));
      return tab;
    }), addButton);
    const shown = blenderOnly() ? workspaces.filter(({ id }) => !isOwn(id)) : workspaces;
    const first = shown.find((w) => w.name === active) ?? shown[0] ?? workspaces[0];
    selected = first.id;
    entering = first.mode === 'OBJECT' ? null : first.mode;
    sync();
  };
  const statusbar = document.querySelector('.bl-statusbar');
  const sync = () => {
    tabs.querySelectorAll('[data-workspace]').forEach(b => b.classList.toggle('active', b.dataset.workspace === current()));
    statusbar.hidden = !workspace().show_statusbar;
  };
  setWorkspaces();
  new MutationObserver(sync).observe(document.querySelector('#workspace'), { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  sync();

  // The version and the build's commit; hovering tells when it last changed.
  function versionLabel() {
    const change = __BYLONDER_CHANGE__;
    const label = Object.assign(document.createElement('span'), { className: 'bl-splash-version', textContent: change ? `${__BYLONDER_VERSION__} (${change.hash})` : __BYLONDER_VERSION__ });
    if (change) label.title = `Last changed ${timeAgo(change.time)}, ${fullDate(change.time)}: ${change.subject}`;
    return label;
  }

  // Laid out like Blender's splash: the art (public/splash.webp, rendered by examples/compositor/splash.py) under the logo and
  // wordmark, and the version, New File and Recent Files, then Open and links.
  function splash() {
    const dialog = document.createElement('dialog');
    dialog.className = 'bl-splash';
    const item = (label, icon, run) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.append(iconEl(icon), label);
      b.onclick = () => { dialog.close(); run(); };
      return b;
    };
    const column = (heading, items) => {
      const c = document.createElement('div');
      c.append(Object.assign(document.createElement('h3'), { textContent: heading }), ...items);
      return c;
    };
    const banner = document.createElement('div');
    banner.className = 'bl-splash-banner';
    const brand = Object.assign(document.createElement('div'), { className: 'bl-splash-brand' });
    brand.append(Object.assign(document.createElement('span'), { className: 'bl-splash-logo' }), Object.assign(document.createElement('span'), { className: 'bl-splash-wordmark', textContent: 'bylonder' }));
    banner.append(brand, versionLabel());
    // What Blender's splash has no entry for (Blender Only leaves it out).
    const added = (element) => { element.dataset.bylonder = ''; return element; };
    const recent = column('Recent Files', []);
    recentProjects().then((projects) => recent.append(...projects.slice(0, 5).map((p) => item(p.name, 'file_blend', () => openProject(p.id))), added(item('More…', 'viewzoom', openProjects))));
    const files = Object.assign(document.createElement('div'), { className: 'bl-splash-columns' });
    // As Blender's: General and the application templates; the examples open in their place.
    const newFile = column('New File', []);
    const exampleItem = (example) => { const entry = item(example.title, 'file_new', () => openExample(example)); return isBlenders(example) ? entry : added(entry); };
    const showExamples = () => newFile.replaceChildren(newFile.firstChild, ...examples.filter((e) => !e.template).map(exampleItem));
    // Blender's demo files, each downloaded only once the user confirms it (demo-files.js).
    const showDemoFiles = () => newFile.replaceChildren(newFile.firstChild,
      ...listedDemoFiles.map((file) => item(file.title, 'url', () => openDemoFile(file, openBlend))));
    newFile.append(item('General', 'file_new', newProject), ...examples.filter((e) => e.template).map(exampleItem),
      added(Object.assign(item('Examples…', 'file_folder', showExamples), { onclick: showExamples })),
      added(Object.assign(item('Blender Demo Files…', 'url', showDemoFiles), { onclick: showDemoFiles })));
    files.append(newFile, recent);
    const links = Object.assign(document.createElement('div'), { className: 'bl-splash-columns bl-splash-links' });
    links.append(
      column('', [item('Open…', 'file_folder', openFile), item('Recover Last Session', 'recover_last', recoverLastSession), added(item('Open from URL…', 'url', () => openFromUrl(openBlend)))]),
      added(column('', [item('Blender Coverage', 'blender', () => import('../coverage/open.js').then((m) => m.openCoverage())), item('Documentation', 'help', () => open(import.meta.env.BASE_URL + 'docs.html', '_blank', 'noopener')), item('Changelog', 'time', () => import('./changelog/open.js').then((m) => m.openChangelog()))])),
    );
    dialog.append(banner, files, links);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    document.body.append(dialog);
    dialog.showModal();
  }
  const hints = $('status-hints'), stats = $('scene-stats'), viewLayer = $('view-layer'), jobs = $('running-jobs');
  // Running jobs as Blender's status bar shows them (uiTemplateRunningJobs): a progress bar with the job's name, and Cancel.
  const job = ({ name, progress, text }) => {
    const bar = Object.assign(document.createElement('span'), { className: 'bl-job-bar', title: text });
    bar.append(Object.assign(document.createElement('span'), { style: `width:${(progress * 100).toFixed(1)}%` }), Object.assign(document.createElement('b'), { textContent: `${text || name} ${Math.round(progress * 100)}%` }));
    const span = Object.assign(document.createElement('span'), { className: 'bl-job' });
    span.append(bar, iconButton('x', 'Cancel', () => send('job-cancel', { name })));
    return span;
  };
  const viewLayerOp = (op) => () => send('view-layer', { op, id: viewLayer.value });
  viewLayer.onchange = viewLayerOp('set');
  const removeViewLayer = iconButton('x', 'Remove View Layer', viewLayerOp('remove'));
  $('view-layer-actions').append(iconButton('duplicate', 'Add View Layer', viewLayerOp('add')), removeViewLayer);
  return {
    confirmReset,
    sync,
    setWorkspaces,
    showScreen: () => sendScreen(null),
    screen,
    workspace,
    splash,
    connect: connected,
    status({ hints: list = [], stats: text = '', offline = false, viewLayers, jobs: running = [] }) {
      jobs.replaceChildren(...running.map(job));
      if (viewLayers) {
        viewLayer.replaceChildren(...viewLayers.list.map(([value, textContent]) => Object.assign(document.createElement('option'), { value, textContent })));
        viewLayer.value = viewLayers.active;
        removeViewLayer.disabled = viewLayers.list.length < 2;
      }
      hints.replaceChildren(...list.map(([icons, label]) => {
        const span = document.createElement('span');
        span.className = 'bl-hint';
        for (const name of icons) span.append(name.startsWith('mouse_') ? iconEl(name) : Object.assign(document.createElement('kbd'), { textContent: name }));
        span.append(label);
        return span;
      }));
      stats.replaceChildren(...(offline ? [Object.assign(document.createElement('span'), { className: 'bl-offline', title: 'Online access is off: Preferences > System > Network' })] : []), text);
      stats.firstElementChild?.append(iconEl('internet_offline'));
    },
  };
}
