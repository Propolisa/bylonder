"""Blender's interface icons (release/datafiles/icons_svg at the port's tag) into public/icons/blender, which BlIcon and
icon.js draw by Blender's icon name in lower case, the theme color each monochrome icon takes (UI_icons.hh:
DEF_ICON_SCENE, DEF_ICON_OBJECT, ...) into src/editors/interface/icon-themes.json, and the size of each icon whose
document is not 1600 units square into src/editors/interface/icon-sizes.json: Blender draws 1600 units at the icon's
size, centered (blf_glyph_cache_add_svg), so a smaller document draws smaller. A shape's opacity in a group with another
is its own, as nanosvg reads it (nsvg__parseAttr), where a browser multiplies them.

usage: python3 -P tools/blender-ui/icons.py
"""
import importlib.util
import json
import os
import re
import xml.etree.ElementTree as ET

# transpile.py by path: -P keeps this folder, whose packages stand in for Python's own, off the import path.
spec = importlib.util.spec_from_file_location('transpile', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'transpile.py'))
transpile = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transpile)
REPO, fetch, listing = transpile.REPO, transpile.fetch, transpile.listing

FOLDER = 'release/datafiles/icons_svg'
OUT = os.path.join(REPO, 'public', 'icons', 'blender')

# The editors' metadata keep their prefixes, by which scripts/blender-icons.mjs leaves them out.
for prefix, uri in {'': 'http://www.w3.org/2000/svg', 'sodipodi': 'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd',
                    'inkscape': 'http://www.inkscape.org/namespaces/inkscape'}.items():
    ET.register_namespace(prefix, uri)


def shape_opacity(source):
    root = ET.fromstring(source)
    parents = {child: parent for parent in root.iter() for child in parent}

    def outer(element):
        while (element := parents.get(element)) is not None:
            if 'opacity' in element.attrib:
                return element

    if not any('opacity' in element.attrib and outer(element) is not None for element in root.iter()):
        return source
    for element in root.iter():
        if not len(element) and 'opacity' not in element.attrib and (group := outer(element)) is not None:
            element.set('opacity', group.get('opacity'))
    for group in {parent for parent in parents.values() if 'opacity' in parent.attrib}:
        del group.attrib['opacity']
    return ET.tostring(root, encoding='unicode')


sizes = {}
for path in listing(FOLDER):
    if path.endswith('.svg'):
        source = shape_opacity(fetch(path))
        open(os.path.join(OUT, os.path.basename(path)), 'w').write(source)
        size = [int(re.search(r'<svg[^>]*?\s%s="([\d.]+)' % key, source, re.S).group(1).split('.')[0]) for key in ('width', 'height')]
        if size != [1600, 1600]:
            sizes[os.path.basename(path)[:-4]] = size
json.dump(sizes, open(os.path.join(REPO, 'src', 'editors', 'interface', 'icon-sizes.json'), 'w'), indent=0, sort_keys=True)
themes = {name: kind.lower() for kind, name in re.findall(r'^DEF_ICON_(SCENE|COLLECTION|OBJECT|OBJECT_DATA|MODIFIER|SHADING|FOLDER)\((\w+)\)',
                                                        fetch('source/blender/editors/include/UI_icons.hh'), re.M)}
json.dump(themes, open(os.path.join(REPO, 'src', 'editors', 'interface', 'icon-themes.json'), 'w'), indent=0, sort_keys=True)
print('icons written', len(os.listdir(OUT)), 'themed', len(themes))
