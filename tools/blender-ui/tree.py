"""Blender's Python as one tree of JS modules: scripts/startup and scripts/modules at the port's tag, transpiled whole by
Transcrypt into src/bl_py/, with Bylonder's modules only at the boundary: Blender's C modules (_bpy, mathutils, idprop,
...) and the Python library modules Transcrypt lacks (here, in boundary/).

The scripts compile as they are, through passes that keep Python's meaning where Transcrypt differs:
- imports from bpy's C modules (bpy.types, bpy.app, ...) import _bpy's, which bpy re-exports;
- TranscryptFixes (transpile.py) for what Transcrypt compiles wrong;
- relative imports as absolute ones;
- imports inside functions, and module-level imports that close an import cycle, as lookups in the module registry
  (boundary/_modules.py), since Transcrypt cannot compile cycles; every module registers itself, and the tree's entry
  module imports them all, so they have loaded before any function runs.

usage: python3 tools/blender-ui/tree.py [--check] [--keep DIR]   (--check compiles without writing src/bl_py; --keep
       prepares the tree in DIR and keeps it, to read what Transcrypt compiled)
"""
import ast
import concurrent.futures
import fnmatch
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

import transpile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(transpile.REPO, 'src', 'bl_py')
# Blender's scripts, and the core add-on Blender's default Preferences enable that Bylonder ships (the pose library).
ROOTS = ['scripts/startup', 'scripts/modules', 'scripts/presets/keyconfig', 'scripts/addons_core/pose_library']
# Blender's presets other than keymaps: scripts of assignments (bpy.context.scene.render.fps = 60) that
# script.execute_preset runs by file each time it is chosen, so they ship as sources the boundary interprets.
PRESETS = 'scripts/presets'
# Blender's bundled add-ons (scripts/addons_core).
ADDONS = 'scripts/addons_core'
# Modules that reach the operating system or the network (downloads, extensions, translations' tooling, the
# interactive console's completion) and add-ons' unit tests, which the browser has no use for.
EXCLUDED = ['_bpy_internal.http*', '_bpy_internal.extensions*', '_bpy_internal.assets.remote_library*', '_bl_i18n_utils*',
            'bl_i18n_utils*', '_bpy_internal.platform*', 'rlcompleter', 'blend_render_info', '_blendfile_header',
            'bl_app_templates_system*', 'console*', 'bl_console_utils*', '*_test']
# bpy's C modules, which bpy's __init__ imports from _bpy.
C_NAMES = {'app', 'context', 'data', 'msgbus', 'props', 'types'}
# Bylonder's modules at the boundary, used by the tree in place of Blender's C modules and Python's library modules.
BOUNDARY = ['boundary', 'mathutils', 'idprop']


# Each of Blender's scripts in the build (by its path there) and where Blender has it ('/blender/scripts/startup/...').
FILES = {}


def module_name(build, path):
    name = os.path.relpath(path, build)[:-3].replace(os.sep, '.')
    return name[:-len('.__init__')] if name.endswith('.__init__') else name


def module_path(build, name):
    path = os.path.join(build, *name.split('.'))
    return os.path.join(path, '__init__.py') if os.path.isdir(path) else path + '.py'


def is_module(build, name):
    return os.path.exists(module_path(build, name))


def assemble(build):
    """Blender's scripts, without the excluded modules and those whose names are not identifiers, then the boundary."""
    files = [f for root in ROOTS for f in transpile.listing(root)]
    with concurrent.futures.ThreadPoolExecutor(16) as pool:
        sources = dict(zip(files, pool.map(transpile.fetch, files)))
    for path, source in sources.items():
        relative = path.split('/', 2)[2]
        name = relative[:-3].replace('/', '.').removesuffix('.__init__')
        if any(fnmatch.fnmatchcase(name, pattern) for pattern in EXCLUDED) or not all(p.isidentifier() for p in name.split('.')):
            continue
        target = os.path.join(build, relative)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        open(target, 'w').write(source)
        FILES[relative] = '/blender/' + path
    presets = [f for f in transpile.listing(PRESETS) if not f.startswith(ROOTS[2])]
    # The add-ons Blender ships whose code the tree does not hold: their __init__.py up to the end of its bl_info, all
    # addon_utils reads of an add-on it does not import (the Add-ons list), and Bylonder's own add-on.
    addons = [f for f in transpile.listing(ADDONS) if f.count('/') == 3 and f.endswith('/__init__.py')]
    with concurrent.futures.ThreadPoolExecutor(16) as pool:
        scripts = {'/blender/' + path: source for path, source in zip(presets, pool.map(transpile.fetch, presets))}
        scripts |= {'/blender/' + path: bl_info_head(source) for path, source in zip(addons, pool.map(transpile.fetch, addons))}
    scripts['/blender/scripts/addons_core/bylonder/__init__.py'] = open(os.path.join(HERE, 'bylonder_addon.py')).read()
    for root, _, names in os.walk(build):
        if root != build and '__init__.py' not in names:
            open(os.path.join(root, '__init__.py'), 'w').close()
    for package in BOUNDARY:
        source = os.path.join(HERE, package)
        target = build if package == 'boundary' else os.path.join(build, package)
        shutil.copytree(source, target, dirs_exist_ok=True)
    open(os.path.join(build, '_files.py'), 'w').write(
        "# Blender's scripts as files where Blender has them (written by tree.py), for the boundary's os.\n"
        f'files = {sorted([*FILES.values(), *scripts])!r}\n'
        f'scripts = {dict(sorted(scripts.items()))!r}\n'
        f'modules = {dict(sorted((path, rel[:-3].replace("/", ".").removesuffix(".__init__")) for rel, path in FILES.items()))!r}\n')


def bl_info_head(source):
    """A module's source up to the line after its bl_info assignment (addon_utils' speedy read stops there)."""
    lines = source.splitlines(keepends=True)
    start = next(i for i, line in enumerate(lines) if line.startswith('bl_info'))
    end = next(i for i in range(start, len(lines)) if not lines[i].rstrip())
    return ''.join(lines[:end + 1])


def bpy_types(build):
    """_bpy/types.py, Blender's bpy.types: RNA's structs as classes with their bases (src/makesrna/rna-structs.json,
    written by Blender) and RNA's C functions (rna_functions.py), then Blender's Python additions to them (_bpy_types.py), as Blender merges the two; modules
    are immutable in JS, so the merge happens here, and _bpy_types re-exports the merged classes."""
    structs = json.load(open(os.path.join(transpile.REPO, 'src', 'makesrna', 'rna-structs.json')))
    order, seen = [], set()
    def visit(name):
        if name in seen:
            return
        seen.add(name)
        if structs[name]['base']:
            visit(structs[name]['base'])
        order.append(name)
    # The classes Blender's scripts define and register (TOPBAR_MT_file_new, ...): RNA lists them as structs, but bpy.types
    # gives the registered class (its __getattr__ below).
    scripts = {n.name for root, _, files in os.walk(build) if os.path.relpath(root, build).split(os.sep)[0] not in ('_bpy',)
               for f in files if f.endswith('.py') and f != '_bpy_types.py'
               for n in ast.parse(open(os.path.join(root, f)).read()).body if isinstance(n, ast.ClassDef)}
    for name in sorted(structs):
        if name not in scripts:
            visit(name)
    additions = ast.parse(open(os.path.join(build, '_bpy_types.py')).read())
    functions = {c.name: c for c in ast.parse(open(os.path.join(HERE, 'rna_functions.py')).read()).body if isinstance(c, ast.ClassDef)}
    defined = [d for n in additions.body for d in transpile.defined_names(n)]
    # The structs Blender's additions define are theirs; those deriving from one come after them.
    def after(name):
        base = structs[name]['base']
        return bool(base) and (base in defined or after(base))
    body = lambda n: ast.unparse(ast.Module(body=functions[n].body, type_ignores=[])).replace('\n', '\n    ') if n in functions else 'pass'
    stub = lambda n: f"class {n}({structs[n]['base'] or 'bpy_struct'}):\n    {body(n)}\n\n\n"
    stubs = ''.join(stub(n) for n in order if n not in defined and not after(n))
    later = ''.join(stub(n) for n in order if n not in defined and after(n))
    body = [n for n in additions.body if not (isinstance(n, ast.ImportFrom) and n.module == '_bpy')]
    for cls in (n for n in body if isinstance(n, ast.ClassDef) and n.name in functions):
        cls.body += functions[cls.name].body
    namespace = 'class _types:\n' + ''.join(f'    {n} = {n}\n' for n in ('bpy_struct', 'bpy_struct_meta_idprop', 'bpy_func', 'ID', 'Struct'))
    open(os.path.join(build, '_bpy', 'types.py'), 'w').write(
        "# Blender's bpy.types: RNA's structs (generated by tree.py) merged with Blender's _bpy_types.py.\n"
        "__pragma__('js', '{}', '/* js-import {blRna, hasStruct} from ../makesrna/rna.js */')\n"
        'class bpy_struct:\n    pass\n\n\n'
        "# bl_rna of every struct class, by its name, as Blender gives each its StructRNA.\n"
        "__pragma__('js', '{}', \"globalThis.Object.defineProperty(bpy_struct, 'bl_rna', {get() { return blRna(this.__name__); }, enumerable: true, configurable: true});\")\n"
        "# Struct.bl_rna_get_subclass (rna_access.cc): a registered subclass's RNA by idname (a node type's).\n"
        "__pragma__('js', '{}', \"bpy_struct.bl_rna_get_subclass = (id, fallback = null) => hasStruct(id) ? blRna(id) : fallback;\")\n"
        '\n\nclass bpy_struct_meta_idprop(type):\n    pass\n\n\n'
        'class bpy_func:\n    pass\n\n\nclass bpy_prop_collection:\n    pass\n\n\n'
        + stubs + namespace + '\n\n' + ast.unparse(ast.Module(body=body, type_ignores=[])) + '\n\n\n' + later
        # Registered classes as bpy.types has them (bpy.types.VIEW3D_MT_editor_menus), as register_class adds them.
        + "\n\ndef __getattr__(name):\n    return _member('_bpy', 'registered').get(name)\n")
    open(os.path.join(build, '_bpy_types.py'), 'w').write(
        "# Blender's _bpy_types.py, merged into _bpy.types by tree.py.\n" + f"from _bpy.types import {', '.join(defined)}\n")


def assigned_names(function):
    """The names a function's own scope assigns, not those of functions, classes and comprehensions in it."""
    names, nodes = set(), list(function.body)
    while nodes:
        node = nodes.pop()
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            names.add(node.id)
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            nodes += list(ast.iter_child_nodes(node))
    return names


class Imports(ast.NodeTransformer):
    """Imports of bpy's C modules as _bpy's, relative imports as absolute ones, imports in functions as registry
    lookups, __file__ as the module's path in Blender's layout and __package__ as its package."""

    def __init__(self, build, name, package, path):
        self.build, self.name, self.package, self.depth, self.path, self.locals = build, name, package, 0, path, []

    def visit_Module(self, node):
        """A package's __import__(name=__name__, fromlist=names) with names a module-level list: its submodules imported
        as its names too, as that __import__ makes them in Python (bl_ui's register() uses them as names)."""
        lists = {t.id: n.value for n in node.body if isinstance(n, ast.Assign) and isinstance(n.value, ast.List) for t in n.targets
                 if isinstance(t, ast.Name)}
        body = []
        for statement in node.body:
            body.append(statement)
            call = statement.value if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call) else None
            fromlist = next((k.value for k in call.keywords if k.arg == 'fromlist'), None) if call and getattr(call.func, 'id', None) == '__import__' else None
            if isinstance(fromlist, ast.Name) and fromlist.id in lists:
                names = [e.value for e in lists[fromlist.id].elts if isinstance(e, ast.Constant)]
                body += [ast.Import([ast.alias(f'{self.name}.{n}', n)]) for n in names if is_module(self.build, f'{self.name}.{n}')]
        node.body = body
        self.generic_visit(node)
        return node

    def visit_Name(self, node):
        constants = {'__file__': self.path, '__package__': self.package}
        return ast.Constant(constants[node.id]) if node.id in constants and isinstance(node.ctx, ast.Load) else node

    def visit_Call(self, node):
        """__import__ and globals(), which Transcrypt lacks, from the module registry; eval and exec of a snippet by
        the boundary's interpreter (_py_eval), over the function's names and the module's; open() of the boundary's io,
        over the read-only file system of Blender's scripts."""
        self.generic_visit(node)
        if isinstance(node.func, ast.Name) and node.func.id in ('eval', 'exec') and node.args:
            names = node.args[-1] if len(node.args) > 1 else ast.Dict([ast.Constant(n) for n in self.locals], [ast.Name(n, ast.Load()) for n in self.locals])
            module = ast.Call(ast.Name('_module', ast.Load()), [ast.Constant(self.name)], [])
            outer = node.args[1:2] if len(node.args) > 2 else []
            return ast.copy_location(ast.Call(ast.Name('_py_' + node.func.id, ast.Load()), [node.args[0], names, module, *outer], []), node)
        if isinstance(node.func, ast.Name) and node.func.id == '__import__':
            node.func.id = '_import'
        elif isinstance(node.func, ast.Name) and node.func.id == 'open' and 'open' not in self.locals:
            node.func.id = '_open'
        elif isinstance(node.func, ast.Name) and node.func.id == 'globals' and not node.args:
            node.args = [ast.Constant(self.name)]
            node.func.id = '_globals'
        return node

    def visit_FunctionDef(self, node):
        self.depth += 1
        # The function's own names, for eval and exec of snippets that use them.
        outer = self.locals
        arguments = node.args.posonlyargs + node.args.args + node.args.kwonlyargs + [a for a in (node.args.vararg, node.args.kwarg) if a]
        self.locals = [a.arg for a in arguments] + sorted(assigned_names(node))
        self.generic_visit(node)
        self.locals = outer
        self.depth -= 1
        return node

    visit_AsyncFunctionDef = visit_FunctionDef

    def absolute(self, node):
        if not node.level:
            module = node.module
        else:
            parts = self.package.split('.')
            module = '.'.join(parts[:len(parts) - node.level + 1] + ([node.module] if node.module else []))
        first, _, rest = module.partition('.')
        if first == 'bpy' and rest.split('.')[0] in C_NAMES and self.name != 'bpy':
            return '_' + module
        if module == 'bpy' and self.name != 'bpy' and all(a.name in C_NAMES for a in node.names):
            return '_bpy'
        return module

    def visit_Import(self, node):
        if not self.depth:
            return node
        return [ast.parse(f'{a.asname or a.name.split(".")[0]} = _module({(a.name if a.asname else a.name.split(".")[0])!r})').body[0]
                for a in node.names]

    def visit_ImportFrom(self, node):
        if node.module == '__future__':
            return None
        module = self.absolute(node)
        # A package's name (from .. import __package__ as base_package, as add-ons take it), which
        # a module of Transcrypt's does not export: the name itself.
        packages = [a for a in node.names if a.name == '__package__']
        if packages:
            node.names = [a for a in node.names if a not in packages]
            named = [ast.parse(f'{a.asname or a.name} = {module!r}').body[0] for a in packages]
            return named + (self.visit_ImportFrom(node) or [] if node.names else [])
        if self.depth:
            return [ast.parse(f'{a.asname or a.name} = _member({module!r}, {a.name!r})').body[0] for a in node.names]
        submodules = [a for a in node.names if is_module(self.build, f'{module}.{a.name}')]
        rest = [a for a in node.names if a not in submodules]
        out = [ast.Import(names=[ast.alias(name=f'{module}.{a.name}', asname=a.asname or a.name)]) for a in submodules]
        return out + ([ast.ImportFrom(module=module, names=rest, level=0)] if rest else [])


def module_imports(build, name, tree):
    """The tree's modules a module imports at its top level, with the statement importing each."""
    out = []
    for node in tree.body:
        if isinstance(node, ast.Import):
            out += [(a.name, node) for a in node.names if is_module(build, a.name)]
        elif isinstance(node, ast.ImportFrom) and is_module(build, node.module):
            out.append((node.module, node))
    return [(target, node) for target, node in out if target != name]


class ModuleAttributes(ast.NodeTransformer):
    """Assignments to an imported module's attributes (_bpy.context = ...) as calls of its __py_setattr__ (write()), as
    ES modules cannot be assigned to from outside; the module reassigns its own binding, which its importers see."""

    assigned = set()  # (module, attribute) pairs the tree assigns, for write()

    def __init__(self, tree):
        self.modules = {a.asname or a.name.split('.')[0]: a.name if a.asname else a.name.split('.')[0]
                        for n in tree.body if isinstance(n, ast.Import) for a in n.names}

    def visit_Assign(self, node):
        self.generic_visit(node)
        target = node.targets[0]
        if len(node.targets) == 1 and isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name) and target.value.id in self.modules:
            ModuleAttributes.assigned.add((self.modules[target.value.id], target.attr))
            setter = ast.Attribute(ast.Name(target.value.id, ast.Load()), '__py_setattr__', ast.Load())
            return ast.copy_location(ast.Expr(ast.Call(setter, [ast.Constant(target.attr), node.value], [])), node)
        return node

    def visit_Delete(self, node):
        """del of a module's attribute as setting it to None: JS modules have no deletable attributes."""
        if len(node.targets) == 1 and isinstance(node.targets[0], ast.Attribute):
            target = node.targets[0]
            return self.visit_Assign(ast.copy_location(ast.Assign([ast.Attribute(target.value, target.attr, ast.Store())], ast.Constant(None)), node))
        return node


def lazy_cycles(build, trees, entry):
    """Module-level `import x` statements that close a cycle, as `x = _lazy('x')`, which write() makes a JS namespace
    import."""
    state, back = {}, {}
    sys.setrecursionlimit(20000)

    def visit(name):
        state[name] = 'open'
        for target, node in module_imports(build, name, trees[name]):
            if state.get(target) == 'open':
                back.setdefault(name, set()).add(id(node))
            elif target not in state and target in trees:
                visit(target)
        state[name] = 'done'
    for name in entry:
        if name not in state:
            visit(name)
    for name, nodes in back.items():
        body = []
        for node in trees[name].body:
            if id(node) in nodes and isinstance(node, ast.Import):
                body += [ast.parse(f'{a.asname or a.name.split(".")[0]} = _lazy({(a.name if a.asname else a.name.split(".")[0])!r})').body[0]
                         for a in node.names]
            else:
                if id(node) in nodes:
                    print(f'{name}: a from-import closes a cycle: {ast.unparse(node)}', file=sys.stderr)
                body.append(node)
        trees[name].body = body


# Python library modules Transcrypt has (transcrypt/modules).
TRANSCRYPT = {'cmath', 'copy', 'dataclasses', 'datetime', 'inspect', 'itertools', 'logging', 'math', 'random', 're', 'time',
              'typing', 'unicodedata', 'warnings', '__future__'}


def referenced_modules(tree):
    """The modules a tree imports, at module level or from functions (_module, _member, _lazy)."""
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and not node.level and node.module:
            yield node.module
        elif isinstance(node, ast.Import):
            yield from (a.name for a in node.names)
        elif isinstance(node, ast.Call) and getattr(node.func, 'id', None) in ('_member', '_module', '_lazy') and node.args \
                and isinstance(node.args[0], ast.Constant):
            yield node.args[0].value


def stub_boundary(build, trees):
    """Names the tree imports from boundary modules that do not define them, and modules neither the tree nor Transcrypt
    has, defined as None (stubbed modules say so), so the tree compiles while the boundary grows."""
    wanted = {}
    def want(module, names=()):
        if module and module.split('.')[0] not in TRANSCRYPT:
            wanted.setdefault(module, set()).update(names)
    for tree in trees.values():
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and not node.level:
                want(node.module, [a.name for a in node.names])
            elif isinstance(node, ast.Import):
                for a in node.names:
                    want(a.name)
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ('_member', '_module', '_lazy') \
                    and all(isinstance(a, ast.Constant) for a in node.args):
                want(node.args[0].value, [node.args[1].value] if len(node.args) > 1 else [])
    for module, names in wanted.items():
        path = module_path(build, module)
        if is_module(build, module) and module_name(build, path) in trees and module.split('.')[0] != '_bpy':
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        for package in (module.rsplit('.', i)[0] for i in range(1, module.count('.') + 1)):
            os.makedirs(os.path.join(build, *package.split('.')), exist_ok=True)
            open(os.path.join(build, *package.split('.'), '__init__.py'), 'a').close()
        # A module of its own the tree lacks says so, so importing it by name fails as a missing module does.
        tree = trees.get(module) or ast.parse(f'# {module}: stubbed by tree.py; not at the boundary yet.\n__stubbed__ = True\n')
        defined = {d for n in tree.body for d in transpile.defined_names(n)}
        missing = sorted(n for n in names - defined if not is_module(build, f'{module}.{n}'))
        tree.body += [ast.parse(f'{n} = None').body[0] for n in missing]
        trees[module] = tree
        if not os.path.exists(path):
            open(path, 'w').close()


def prepare(build):
    """The passes over every module; returns the modules' names."""
    trees = {}
    sources = [os.path.join(root, file) for root, _, names in os.walk(build) for file in names if file.endswith('.py')]
    transpile.TranscryptFixes.module_functions = {
        module_name(build, path): {n.name for n in ast.parse(open(path).read()).body if isinstance(n, ast.FunctionDef)} for path in sources}
    for root, _, names in sorted(os.walk(build)):
        for file in sorted(names):
            if file.endswith('.py'):
                path = os.path.join(root, file)
                name = module_name(build, path)
                package = name if file == '__init__.py' else name.rpartition('.')[0]
                tree = ast.parse(open(path).read())
                relative = os.path.relpath(path, build).replace(os.sep, '/')
                tree = Imports(build, name, package, FILES.get(relative, '/blender/scripts/' + relative)).visit(tree)
                tree = ModuleAttributes(tree).visit(tree)
                trees[name] = transpile.TranscryptFixes().visit(ast.parse(ast.unparse(tree)))
    # The boundary first, then bpy, then the rest: Blender sets up _bpy before any script runs.
    boundary = {f.removesuffix('.py') for f in os.listdir(os.path.join(HERE, 'boundary'))} | set(BOUNDARY)
    first = lambda n: (0 if n.split('.')[0] in boundary else 1 if n.split('.')[0] == 'bpy' else 2, n)
    lazy_cycles(build, trees, sorted((n for n in trees if n != '_modules'), key=first))
    stub_boundary(build, trees)
    # Every module, stubs included: those only looked up from functions load here too, and first Transcrypt's library
    # modules the tree uses, which register like the others.
    library = sorted({m for tree in trees.values() for m in referenced_modules(tree) if m in TRANSCRYPT - {'__future__', 'typing'}})
    entry = library + sorted((n for n in trees if n != '_modules'), key=first)
    # Blender's startup (bpy.main(), called at the end of bpy's __init__, which loads the scripts) runs from the entry
    # module once every module has loaded: modules load ahead of their use here, not on import as in Python.
    trees['bpy'].body = [n for n in trees['bpy'].body if not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Call)
                                                               and isinstance(n.value.func, ast.Name) and n.value.func.id == 'main')]
    for name, tree in trees.items():
        source = ast.unparse(tree)
        if name != '_modules' and re.search(r'\b_(module|member|lazy|import|globals)\(', source):
            source = 'from _modules import _module, _member, _lazy, _import, _globals\n' + source
        if name != '_py_eval' and re.search(r'\b_py_(eval|exec)\(', source):
            source = 'from _py_eval import _py_eval, _py_exec\n' + source
        if name != 'io' and re.search(r'\b_open\(', source):
            source = 'from io import _open\n' + source
        helpers = transpile.helpers_used(source)
        source = (f'from _helpers import {", ".join(helpers)}\n' if helpers else '') + source
        # Operator overloading for the tree's modules (a + b of lists), not for Transcrypt's, which assume JS operators;
        # with it, loops index their iterable, so iterators become lists (iconv, __i__).
        open(module_path(build, name), 'w').write("__pragma__('opov')\n__pragma__('iconv')\n" + source)
    open(module_path(build, '_helpers'), 'w').write("__pragma__('opov')\n__pragma__('iconv')\n" + transpile.HELPERS)
    # Aliased: Transcrypt names an imported module by its name without underscores, so _bpy_types and bpy_types collide.
    # Reversed: Transcrypt emits a module's imports last first.
    open(os.path.join(build, '__main__.py'), 'w').write(''.join(f'import {n} as _m{i}\n' for i, n in reversed(list(enumerate(entry))))
                                                       + f'_m{entry.index("bpy")}.main()\n')
    return entry


# The Python with the Transcrypt the tree is compiled with (npm run tools installs it into .tools/transcrypt).
TRANSCRYPT_PYTHON = next((p for p in (os.path.join(transpile.REPO, '.tools', 'transcrypt', 'Scripts', 'python.exe'),
                                      os.path.join(transpile.REPO, '.tools', 'transcrypt', 'bin', 'python')) if os.path.exists(p)), sys.executable)


def compile_tree(build):
    result = subprocess.run([TRANSCRYPT_PYTHON, '-P', '-s', '-m', 'transcrypt', '-b', '-n', '-k', '-m', '__main__.py'], cwd=build,
                            capture_output=True, text=True, env={**os.environ, 'PYTHONHASHSEED': '0'})
    if 'Error while compiling' in result.stdout + result.stderr:
        sys.exit((result.stdout + result.stderr).split('Error while compiling')[-1])
    target = os.path.join(build, '__target__')
    if not os.path.isdir(target):
        sys.exit('Transcrypt wrote nothing: ' + (result.stdout + result.stderr)[-3000:])
    return target


# Bylonder's JS modules a boundary module imports, written in a pragma as this comment: Transcrypt would resolve an
# import statement in a pragma as a Python module.
JS_IMPORT = r'/\* js-import (\{[^}]*\}) from (\S+) \*/'


def forwarded(script, attributes):
    """The __py_setattr__ cases for imported names among a module's attributes that other modules assign: the module
    they come from sets them, and this module's live binding follows."""
    cases = ''
    for name in sorted(attributes):
        found = re.search(rf"^import \{{[^}}]*?\b(\w+) as {name}\b[^}}]*\}} from ('[^']*');$|^import \{{[^}}]*?\b{name}\b[^}}]*\}} from ('[^']*');$", script, flags=re.M)
        if found and not re.search(rf'^export var {name}\b', script, flags=re.M):
            source, path = found[1] or name, found[2] or found[3]
            script = f"import * as __source_{name}__ from {path};\n" + script
            cases += f"\t\tcase {name!r}: __source_{name}__.__py_setattr__ ({source!r}, value); break;\n"
    return script, cases


def reexport(script):
    """A module's imported names exported too, as in Python they are its attributes (bpy.path.extensions_image)."""
    exported = set(re.findall(r'^export (?:var|function|class) (\w+)', script, flags=re.M))
    exported |= {n.split(' as ')[-1].strip() for group in re.findall(r'^export \{([^}]*)\};', script, flags=re.M) for n in group.split(',')}
    imported = [n.split(' as ')[-1].strip() for group in re.findall(r"^import \{([^}]*)\} from '\./(?!org\.transcrypt)[^']*';", script, flags=re.M)
                for n in group.split(',')]
    missing = sorted(set(imported) - exported - {''})
    return script + (f"\nexport {{{', '.join(missing)}}};\n" if missing else '')


def write(target, modules):
    """The modules, each registering itself in the module registry, into src/bl_py."""
    shutil.rmtree(OUT, ignore_errors=True)
    os.makedirs(OUT)
    # Modules with a module-level __getattr__ (PEP 562), which their importers see through it.
    dynamic = {f for f in os.listdir(target) if f.endswith('.js') and re.search(r'^export var __getattr__ =', open(os.path.join(target, f)).read(), flags=re.M)}
    for file in os.listdir(target):
        if not file.endswith('.js'):
            continue
        script = transpile.finish(file, open(os.path.join(target, file)).read())
        # Blender's RNA has a class named Object, which shadows JS's in the modules defining or importing it.
        script = re.sub(r'\bObject\.(defineProperty|defineProperties|getOwnPropertyNames|getOwnPropertyDescriptor|create|keys|assign|'
                        r'getPrototypeOf|setPrototypeOf|entries)\b', r'globalThis.Object.\1', script)
        # Imports closing a cycle as JS namespace imports, which JS allows in a cycle (Transcrypt does not): the
        # module's re-exports are live before its own code has run, as a partly run module is in Python.
        lazy_call = r"(?:_lazy \(|__call__ \(_lazy, null, )'([\w.]+)'\)"  # without and with operator overloading
        lazy = sorted(set(re.findall(lazy_call, script)))
        for i, module in enumerate(lazy):
            script = re.sub(lazy_call.replace(r"([\w.]+)", re.escape(module)), f'__cycle{i}__', script)
            script = f"import * as __cycle{i}__ from './{module}.js';\n" + script
        # Bylonder's JS modules the boundary imports (Transcrypt would look for an import in a pragma as Python).
        imports = re.findall(JS_IMPORT, script)
        script = ''.join(f"import {names} from '{path}';\n" for names, path in imports) + re.sub(JS_IMPORT, '', script)
        for module in dynamic - {file}:
            script = re.sub(rf"^import \* as (\w+) from '\./{re.escape(module)}';$",
                            rf"import * as __module_\1__ from './{module}';\nvar \1 = globalThis.__py_module_getattr__ (__module_\1__);", script, flags=re.M)
        script = reexport(script)
        script, cases = forwarded(script, {attribute for module, attribute in ModuleAttributes.assigned if module == file[:-3]})
        variables = re.findall(r'^export var (\w+)', script, flags=re.M)
        script += ('\nexport function __py_setattr__ (key, value) {\n\tswitch (key) {\n'
                   + ''.join(f'\t\tcase {v!r}: {v} = value; break;\n' for v in variables) + cases
                   + "\t\tdefault: throw new Error (`module attribute ${key} cannot be set`);\n\t}\n}\n")
        name = file[:-3]
        path = FILES.get(name.replace('.', '/') + '/__init__.py', '')
        if '/addons_core/' in path:
            # An add-on's file, whose time addon_utils keeps to reload it.
            script += f"export var __file__ = '{path}';\n"
        if name in modules:
            # Registered first: a module imported in a cycle is used before it has run to its end, as in Python.
            script = f"import * as __self__ from './{file}';\n(globalThis.__py_modules ??= {{}})[{name!r}] = __self__;\n" + script
        open(os.path.join(OUT, file), 'w', newline='\n').write(f'// Generated by tools/blender-ui/tree.py from Blender {transpile.TAG}; do not edit.\n' + script)
    print(f'wrote {len(os.listdir(OUT))} files to {os.path.relpath(OUT, transpile.REPO)}')


def main():
    keep = sys.argv[sys.argv.index('--keep') + 1] if '--keep' in sys.argv else None
    if keep:
        shutil.rmtree(keep, ignore_errors=True)
        os.makedirs(keep)
    with tempfile.TemporaryDirectory() as temporary:
        build = keep or temporary
        assemble(build)
        bpy_types(build)
        modules = prepare(build)
        target = compile_tree(build)
        print(f'{len(modules)} modules compiled')
        if '--check' not in sys.argv:
            write(target, set(modules))


if __name__ == '__main__':
    main()
