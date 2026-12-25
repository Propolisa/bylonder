/* Blender's uiLayout lays out every panel, header, menu and popup, and each finished block leaves the module as one
 * layout tree (JSON) that the browser draws (src/editors/interface/layout-view.js): layouts with their alignment, scale
 * and state, and buttons by kind with their RNA property or operator and its properties, text, icon, and where
 * Blender placed them, in UI units. A block's layouts are recorded when Blender resolves them (block_layout_resolve, linked with
 * --wrap), as it frees them then; its buttons are written once the block ends. Buttons stay valid until the next
 * draw of what holds them, and JS presses them by their address. */
#include <algorithm>
#include <cfloat>
#include <cmath>
#include <map>
#include <memory>
#include <set>
#include <vector>
#include <sstream>
#include <string>

#include "BKE_context.hh"
#include "BKE_icons.hh"
#include "BKE_studiolight.h"
#include "IMB_imbuf_types.hh"
#include "IMB_colormanagement.hh"
#include "BKE_idprop.hh"
#include "BKE_modifier.hh"
#include "BKE_preview_image.hh"
#include "BKE_screen.hh"
#include "BLI_listbase.h"
#include "BLI_math_color.h"
#include "BLI_hash.h"
#include "BLI_ghash.h"
#include "BLI_math_vector.h"
#include "BLI_rect.h"
#include "BLI_string.h"
#include "DNA_modifier_types.h"
#include "DNA_object_types.h"
#include "DNA_screen_types.h"
#include "DNA_view3d_types.h"
#include "DNA_world_types.h"
#include "DNA_scene_types.h"
#include "ED_screen.hh"
#include "ED_view3d.hh"
#include "MEM_guardedalloc.h"
#include "RNA_enum_types.hh"
#include "RNA_access.hh"
#include "RNA_prototypes.hh"
#include "UI_abstract_view.hh"
#include "UI_grid_view.hh"
#include "UI_interface_c.hh"
#include "UI_interface_layout.hh"
#include "WM_api.hh"
#include "WM_types.hh"

#include "interface_intern.hh"
#include "regions/interface_regions_intern.hh"
#include "rna-runtime.hh"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

extern "C" const char *ui_icon_name(int icon);

namespace blender {
void buttons_context_compute(const bContext *C, SpaceProperties *sbuts);
}

namespace blender::ui {

/* A popup menu's laid out block, as the running invoke's popup (anim-api.cc). */
void popup_layout_open(const std::string &title, const std::string &layout);
/* A panel to open as a popup, as the running operator's. */
void popup_panel_open(const char *idname, bool keep_open);
}  // namespace blender::ui
namespace blender {
extern void (*operator_call_handover)(wmOperatorType *ot, PointerRNA *properties);
std::string operator_values_json(PointerRNA *ptr);
}  // namespace blender
namespace blender::ui {

/* What interface_layout.cc's ButtonItem and LayoutRoot hold (it defines the structs privately). */
struct RecordedItem : public Item {
  Button *but;
};
struct RecordedRoot {
  RecordedRoot *next, *prev;
  LayoutType type;
  wm::OpCallContext opcontext;
  int emw, emh;
  int padding;
  const uiStyle *style;
  Block *block;
  Layout *layout;
};

/* interface_layout.cc's ItemType, by value. */
static const char *const LAYOUT_KINDS[] = {"button", "row", "header", "body", "column", "column_flow", "row_flow", "grid_flow",
                                           "box", "absolute", "split", "overlap", "radial", "root"};
static const char *const ALIGNMENTS[] = {"EXPAND", "LEFT", "CENTER", "RIGHT"};
static const char *const EMBOSS[] = {"NORMAL", "NONE", "PULLDOWN", "RADIAL", "NONE_OR_STATUS", "UNDEFINED"};

/* A layout as it was when resolved, or a button. */
struct Node {
  int kind = 0;
  Button *but = nullptr;
  bool align = false, active = true, enabled = true, alert = false;
  LayoutAlign alignment = LayoutAlign::Expand;
  EmbossType emboss = EmbossType::Undefined;
  float scale[2] = {1.0f, 1.0f}, units[2] = {0.0f, 0.0f};
  std::vector<Node> children;
};

/* A resolved root layout of a block: a panel's header, preset or body, a header region's row, a menu's column. */
struct Root {
  LayoutType type;
  Node node;
};
static std::map<const Block *, Vector<Root>> recorded;
/* Those nothing asked for: a region Blender lays out itself as an operator ends (the redo panel's) frees its blocks
 * later, and another block may then stand at their address. */
void layouts_forget() { recorded.clear(); }

static Node record(const Item *item)
{
  Node node;
  node.kind = int(item->type());
  if (node.kind == 0) {
    node.but = static_cast<const RecordedItem *>(item)->but;
    return node;
  }
  const Layout &layout = *static_cast<const Layout *>(item);
  node.align = layout.align();
  node.active = layout.active();
  node.enabled = layout.enabled();
  node.alert = layout.red_alert();
  node.alignment = layout.alignment();
  node.emboss = layout.emboss();
  node.scale[0] = layout.scale_x() ? layout.scale_x() : 1.0f;
  node.scale[1] = layout.scale_y() ? layout.scale_y() : 1.0f;
  node.units[0] = layout.ui_units_x();
  node.units[1] = layout.ui_units_y();
  for (const Item *child : layout.items()) {
    node.children.push_back(record(child));
  }
  return node;
}

}  // namespace blender::ui

using namespace blender;
using namespace blender::ui;

#define RESOLVE _ZN7blender2ui20block_layout_resolveEPNS0_5BlockE
#define WRAP_(prefix, name) prefix##name
#define WRAP(prefix, name) WRAP_(prefix, name)
extern "C" int2 WRAP(__real_, RESOLVE)(Block *block);
/* port-override: records the block's layouts before Blender resolves and frees them. */
extern "C" int2 WRAP(__wrap_, RESOLVE)(Block *block)
{
  for (Link *link = static_cast<Link *>(block->layouts.first); link; link = link->next) {
    const RecordedRoot &root = *reinterpret_cast<RecordedRoot *>(link);
    recorded[block].append({root.type, record(root.layout)});
  }
  return WRAP(__real_, RESOLVE)(block);
}

static void button_replace(Node &node, const Button *from, Button *to)
{
  if (node.but == from) {
    node.but = to;
  }
  for (Node &child : node.children) {
    button_replace(child, from, to);
  }
}

#define REPLACE _ZN7blender2ui28button_group_replace_but_ptrEPNS0_5BlockEPKNS0_6ButtonEPS3_
extern "C" void WRAP(__real_, REPLACE)(Block *block, const Button *from, Button *to);
/* port-override: an active button (one under the mouse) stays when its block is drawn again, and the new one goes
 * (but_update_from_old_block): the layouts recorded follow. */
extern "C" void WRAP(__wrap_, REPLACE)(Block *block, const Button *from, Button *to)
{
  if (auto found = recorded.find(block); found != recorded.end()) {
    for (Root &root : found->second) {
      button_replace(root.node, from, to);
    }
  }
  WRAP(__real_, REPLACE)(block, from, to);
}

namespace blender::ui {

/* JSON. */

static void quote(std::ostringstream &out, StringRef text)
{
  out << '"';
  for (const char c : text) {
    if (c == '"' || c == '\\') {
      out << '\\' << c;
    }
    else if (uchar(c) < 0x20) {
      out << "\\u00" << "0123456789abcdef"[c >> 4] << "0123456789abcdef"[c & 15];
    }
    else {
      out << c;
    }
  }
  out << '"';
}
static void key(std::ostringstream &out, const char *name) { out << ",\"" << name << "\":"; }
static void pointer_json(std::ostringstream &out, const PointerRNA &ptr)
{
  out << '[' << uintptr_t(ptr.type) << ',' << uintptr_t(ptr.owner_id) << ',' << uintptr_t(ptr.data) << ']';
}
static void rna_json(std::ostringstream &out, const char *name, const PointerRNA &ptr, PropertyRNA *prop, int index)
{
  key(out, name);
  out << "{\"pointer\":";
  pointer_json(out, ptr);
  out << ",\"owner\":";
  quote(out, ptr.type ? RNA_struct_identifier(ptr.type) : "");
  out << ",\"prop\":";
  quote(out, RNA_property_identifier(prop));
  out << ",\"index\":" << index;
  /* A number's type, subtype, unit and precision as the property is defined for this data (a node group input's are
   * its socket's), which the page shows the value by. */
  const PropertyType type = RNA_property_type(prop);
  if (ELEM(type, PROP_INT, PROP_FLOAT)) {
    const char *subtype = "", *unit = "";
    RNA_enum_identifier(rna_enum_property_subtype_items, RNA_property_subtype(prop), &subtype);
    RNA_enum_identifier(rna_enum_property_unit_items, RNA_SUBTYPE_UNIT(RNA_property_subtype(prop)), &unit);
    out << ",\"type\":\"" << (type == PROP_INT ? 'I' : 'F') << "\",\"subtype\":";
    quote(out, subtype);
    out << ",\"unit\":";
    quote(out, unit);
    if (type == PROP_FLOAT) {
      float min, max, step, precision;
      RNA_property_float_ui_range(const_cast<PointerRNA *>(&ptr), prop, &min, &max, &step, &precision);
      out << ",\"precision\":" << int(precision);
    }
  }
  out << '}';
}

static const char *button_type_name(ButtonType type)
{
  switch (type) {
#define TYPE(name, text) \
  case ButtonType::name: \
    return text;
    TYPE(But, "BUT") TYPE(Row, "ROW") TYPE(Text, "TEXT") TYPE(TextBox, "TEXTBOX") TYPE(Menu, "MENU")
    TYPE(ButMenu, "BUTMENU") TYPE(Num, "NUM") TYPE(NumSlider, "NUMSLIDER") TYPE(Toggle, "TOGGLE")
    TYPE(ToggleN, "TOGGLE_N") TYPE(IconToggle, "ICON_TOGGLE") TYPE(IconToggleN, "ICON_TOGGLE_N")
    TYPE(ButToggle, "BUT_TOGGLE") TYPE(Checkbox, "CHECKBOX") TYPE(CheckboxN, "CHECKBOX_N") TYPE(Color, "COLOR")
    TYPE(Tab, "TAB") TYPE(Popover, "POPOVER") TYPE(Scroll, "SCROLL") TYPE(Block, "BLOCK") TYPE(Label, "LABEL")
    TYPE(KeyEvent, "KEYEVENT") TYPE(HsvCube, "HSVCUBE") TYPE(Pulldown, "PULLDOWN") TYPE(Roundbox, "ROUNDBOX")
    TYPE(ColorBand, "COLORBAND") TYPE(Unitvec, "UNITVEC") TYPE(Curve, "CURVE") TYPE(CurveProfile, "CURVEPROFILE")
    TYPE(ListBox, "LISTBOX") TYPE(ListRow, "LISTROW") TYPE(HsvCircle, "HSVCIRCLE") TYPE(TrackPreview, "TRACKPREVIEW")
    TYPE(SearchMenu, "SEARCH_MENU") TYPE(Extra, "EXTRA") TYPE(PreviewTile, "PREVIEW_TILE") TYPE(HotkeyEvent, "HOTKEY_EVENT")
    TYPE(Image, "IMAGE") TYPE(Histogram, "HISTOGRAM") TYPE(Waveform, "WAVEFORM") TYPE(Vectorscope, "VECTORSCOPE")
    TYPE(Progress, "PROGRESS") TYPE(NodeSocket, "NODESOCKET") TYPE(Sepr, "SEPR") TYPE(SeprLine, "SEPR_LINE")
    TYPE(SeprSpacer, "SEPR_SPACER") TYPE(Grip, "GRIP") TYPE(Decorator, "DECORATOR") TYPE(ViewItem, "VIEW_ITEM")
#undef TYPE
  }
  return "BUT";
}

static bool is_toggle(const Button *but)
{
  return ELEM(but->type, ButtonType::Toggle, ButtonType::ToggleN, ButtonType::IconToggle, ButtonType::IconToggleN,
              ButtonType::ButToggle, ButtonType::Checkbox, ButtonType::CheckboxN);
}

/* Where Blender placed a button or a layout's buttons, in UI units from the block's top left (y down), and its size. */
static void rect_json(std::ostringstream &out, const rctf &rect)
{
  char numbers[128];
  SNPRINTF(numbers, ",\"x\":%.5g,\"y\":%.5g,\"w\":%.5g,\"h\":%.5g", rect.xmin / UI_UNIT_X, -rect.ymax / UI_UNIT_Y,
           BLI_rctf_size_x(&rect) / UI_UNIT_X, BLI_rctf_size_y(&rect) / UI_UNIT_Y);
  out << numbers;
}

/* A button: its kind, address, text (its label, and what it shows when that differs: a number's value with its unit,
 * an enum's item), icon, size, state, and what it edits or runs. */
/* A number JSON can hold: an infinite range (a property without bounds) as the largest double, NaN as 0. */
static double json_number(const double value) { return std::isnan(value) ? 0.0 : std::clamp(value, -DBL_MAX, DBL_MAX); }

/* An icon made at run time (their ids start at BIFICONID_LAST_STATIC), or null for one of Blender's own. */
static const Icon *dynamic_icon(const int icon) { return icon >= BIFICONID_LAST_STATIC ? BKE_icon_get(icon) : nullptr; }

/* An icon's own pixels: an ID's or asset's preview loaded from its file, or an image, `big` for the size a tile shows
 * it at, else an icon's, or the other where only that is loaded (icon_draw_size). */
struct IconPixels {
  const uint *rect = nullptr;
  int size[2] = {};
  int64_t version = 0;
};
static IconPixels icon_pixels_get(const Icon &icon, const bool big)
{
  if (icon.obj_type == ICON_DATA_IMBUF) {
    const ImBuf *ibuf = static_cast<const ImBuf *>(icon.obj);
    return {reinterpret_cast<const uint *>(ibuf->byte_data()), {ibuf->x, ibuf->y}, 1};
  }
  const PreviewImage *preview = icon.obj_type == ICON_DATA_ID ? BKE_previewimg_id_get(static_cast<const ID *>(icon.obj)) :
                                icon.obj_type == ICON_DATA_PREVIEW ? static_cast<const PreviewImage *>(icon.obj) : nullptr;
  for (const eIconSizes size : {big ? ICON_SIZE_PREVIEW : ICON_SIZE_ICON, big ? ICON_SIZE_ICON : ICON_SIZE_PREVIEW}) {
    if (preview && preview->rect[size] && !BKE_previewimg_is_rendering(preview, size)) {
      return {preview->rect[size], {int(preview->w[size]), int(preview->h[size])}, preview->changed_timestamp[size] * NUM_ICON_SIZES + size + 1};
    }
  }
  return {};
}
/* The icon's pixels as RGBA bytes with straight alpha (Blender's previews are premultiplied), bottom row first. */
EXPORT(icon_pixels) const uchar *icon_pixels(const int icon, const bool big, int r_size[2])
{
  static std::vector<uchar> straight;
  const Icon *data = dynamic_icon(icon);
  const IconPixels pixels = data ? icon_pixels_get(*data, big) : IconPixels{};
  if (!pixels.rect) {
    return nullptr;
  }
  r_size[0] = pixels.size[0], r_size[1] = pixels.size[1];
  straight.assign(reinterpret_cast<const uchar *>(pixels.rect), reinterpret_cast<const uchar *>(pixels.rect + size_t(r_size[0]) * r_size[1]));
  for (size_t i = 0; i < straight.size(); i += 4) {
    for (int c = 0; c < 3 && straight[i + 3]; c++) {
      straight[i + c] = uchar(std::min(255, (int(straight[i + c]) * 255 + straight[i + 3] / 2) / straight[i + 3]));
    }
  }
  return straight.data();
}

/* What an icon previews: the ID (id_icon_get: a material's, world's, light's, texture's or image's), which the page
 * renders (editors/render/render-preview.js) where Blender renders it on the GPU; a studio light (its icon drawn by
 * studiolight_icon_pixels); or another icon with pixels of its own (icon_pixels), with their version. */
static void icon_id_json(std::ostringstream &out, const int icon, const bool big)
{
  const Icon *data = dynamic_icon(icon);
  const bool rendered = data && data->obj_type == ICON_DATA_ID && ELEM(data->id_type, ID_MA, ID_WO, ID_LA, ID_TE, ID_IM);
  if (const IconPixels pixels = data && !rendered ? icon_pixels_get(*data, big) : IconPixels{}; pixels.rect) {
    out << ",\"icon_pixels\":[" << icon << ',' << big << ',' << pixels.version << ']';
  }
  else if (data && data->obj_type == ICON_DATA_ID) {
    key(out, "icon_id");
    pointer_json(out, RNA_id_pointer_create(static_cast<ID *>(data->obj)));
  }
  else if (data && data->obj_type == ICON_DATA_STUDIOLIGHT) {
    key(out, "icon_studiolight");
    out << icon;
  }
}

/* A studio light's icon as Blender draws it on the CPU (studiolight_icon_job_exec's BKE_studiolight_preview: a world's
 * sphere, a studio light's lit sphere, a MatCap), STUDIOLIGHT_ICON_SIZE pixels square, RGBA bytes bottom row first;
 * null for another icon. */
EXPORT(studiolight_icon_pixels) const uint *studiolight_icon_pixels(const int icon)
{
  static std::vector<uint> pixels(STUDIOLIGHT_ICON_SIZE * STUDIOLIGHT_ICON_SIZE);
  const Icon *data = dynamic_icon(icon);
  if (!data || data->obj_type != ICON_DATA_STUDIOLIGHT) {
    return nullptr;
  }
  BKE_studiolight_preview(pixels.data(), static_cast<StudioLight *>(data->obj), data->id_type);
  return pixels.data();
}
EXPORT(studiolight_icon_size) int studiolight_icon_size() { return STUDIOLIGHT_ICON_SIZE; }
/* Blender's studio lights listed again (BKE_studiolight_refresh) once the page has put their datafiles in place: the
 * module lists them as it starts, before it has them. */
EXPORT(studiolights_refresh) void studiolights_refresh() { BKE_studiolight_refresh(); }
/* A world's or MatCap's studio light image as Blender reads it (its equirectangular radiance, a MatCap's diffuse or,
 * with `specular`, its specular), float RGBA in the working color space, rows bottom first, its width and height in
 * `r_size`; null where it has none. By the light's name and type (STUDIOLIGHT_TYPE_WORLD, STUDIOLIGHT_TYPE_MATCAP). */
EXPORT(studiolight_image)
const float *studiolight_image(const char *name, const int type, const bool specular, int *r_size)
{
  StudioLight *sl = BKE_studiolight_find(name, type);
  if (!sl) {
    return nullptr;
  }
  BKE_studiolight_ensure_flag(sl, STUDIOLIGHT_EXTERNAL_IMAGE_LOADED);
  const ImBuf *ibuf = !(sl->flag & STUDIOLIGHT_TYPE_MATCAP) ? sl->equirect_radiance_buffer :
                      specular                              ? sl->matcap_specular.ibuf :
                                                              sl->matcap_diffuse.ibuf;
  if (!ibuf || !ibuf->float_buffer.data) {
    return nullptr;
  }
  r_size[0] = ibuf->x;
  r_size[1] = ibuf->y;
  return ibuf->float_buffer.data;
}

/* blender-port: workbench_resources.cc SceneResources::init and overlay_background.hh's background choice, in the
 * draw engines (not in the module). Solid shading's lighting in the 3D View of the context, as SceneResources::init fills its
 * world data: its lighting (V3D_LIGHTING_*), whether specular highlights show, whether the MatCap is flipped, then each
 * of 4 lights' direction (view space, before World Space Lighting's rotation), diffuse color and wrap, and specular
 * color (4 floats each), then the ambient color (3); then its Single color (3), whether it culls back faces, and its
 * background as overlay_background.hh draws it: its type (V3D_SHADING_BACKGROUND_*) and color (the world's horizon or
 * the Viewport color, 3). */
EXPORT(workbench_world) bool workbench_world(bContext *C, float *out)
{
  const View3D *v3d = CTX_wm_view3d(C);
  if (!v3d) {
    return false;
  }
  const View3DShading &shading = v3d->shading;
  StudioLight *sl = shading.light == V3D_LIGHTING_MATCAP ? BKE_studiolight_find(shading.matcap, STUDIOLIGHT_TYPE_MATCAP) :
                                                           nullptr;
  if (!sl) {
    sl = BKE_studiolight_find(shading.studio_light, STUDIOLIGHT_TYPE_STUDIO);
  }
  out[0] = shading.light;
  out[1] = sl && (shading.flag & V3D_SHADING_SPECULAR_HIGHLIGHT) && (sl->flag & STUDIOLIGHT_SPECULAR_HIGHLIGHT_PASS);
  out[2] = (shading.flag & V3D_SHADING_MATCAP_FLIP_X) != 0;
  for (int i = 0; i < 4; i++) {
    float *light = out + 3 + i * 12;
    const SolidLight *solid = sl ? &sl->light[i] : nullptr;
    const bool on = solid && solid->flag;
    const float off[3] = {1.0f, 0.0f, 0.0f}, black[3] = {0.0f, 0.0f, 0.0f};
    copy_v3_v3(light, on ? solid->vec : off);
    copy_v3_v3(light + 4, on ? solid->col : black);
    light[7] = on ? solid->smooth : 0.0f;
    copy_v3_v3(light + 8, on ? solid->spec : black);
    light[3] = light[11] = 0.0f;
  }
  const float white[3] = {1.0f, 1.0f, 1.0f};
  copy_v3_v3(out + 51, sl ? sl->light_ambient : white);
  copy_v3_v3(out + 54, shading.single_color);
  out[57] = (shading.flag & V3D_SHADING_BACKFACE_CULLING) != 0;
  const World *world = CTX_data_scene(C)->world;
  const bool world_background = shading.background_type == V3D_SHADING_BACKGROUND_WORLD && world;
  out[58] = world_background || shading.background_type == V3D_SHADING_BACKGROUND_VIEWPORT ? shading.background_type :
                                                                                               V3D_SHADING_BACKGROUND_THEME;
  copy_v3_v3(out + 59, world_background ? &world->horr : shading.background_color);
  return true;
}

/* A 3D View's colors for what is drawn over it (display values): its background (3), its text's and its text's shadow's
 * (4 each). */
EXPORT(view3d_colors) void view3d_colors(const bContext *C, float *out)
{
  const Scene *scene = CTX_data_scene(C);
  const View3D *v3d = CTX_wm_view3d(C);
  theme::theme_set(SPACE_VIEW3D, RGN_TYPE_WINDOW);
  ED_view3d_background_color_get(scene, v3d, out);
  ED_view3d_text_colors_get(scene, v3d, out + 3, out + 7);
}

/* blender-port: workbench_materials.cc Material::Material(Object &, bool), which the draw engine (not in the module)
 * holds: Solid shading's Object or Random color of an object, its Object Color, or a hue hashed from its name (and its
 * library's path), in the scene linear space. */
EXPORT(workbench_object_color) void workbench_object_color(const Object *ob, const bool random, float *out)
{
  if (!random) {
    copy_v3_v3(out, ob->color);
    return;
  }
  uint hash = BLI_ghashutil_strhash_p_murmur(ob->id.name);
  if (ob->id.lib) {
    hash = (hash * 13) ^ BLI_ghashutil_strhash_p_murmur(ob->id.lib->filepath);
  }
  const float hsv[3] = {BLI_hash_int_01(hash), 0.5f, 0.8f};
  hsv_to_rgb_v(hsv, out);
  IMB_colormanagement_rec709_to_scene_linear(out, out);
}

/* A button's popover panel, also a property's drawn as one (blender-port: interface_handlers.cc button_activate_init). */
static PanelType *button_popover_get(const Button *but)
{
  if (button_menu_draw_as_popover(but)) {
    return WM_paneltype_find(static_cast<const char *>(but->func_argN), false);
  }
  return button_paneltype_get(but);
}

static void button_json(std::ostringstream &out, Button *but)
{
  if (!but->block->endblock) {
    button_update(but);
  }
  out << "{\"kind\":\"button\",\"type\":\"" << button_type_name(but->type) << "\",\"id\":" << uintptr_t(but);
  if (!but->str.empty()) {
    key(out, "text");
    quote(out, but->str);
  }
  if (but->drawstr != but->str) {
    key(out, "display");
    quote(out, but->drawstr);
  }
  if (const int icon = button_icon(but)) {
    key(out, "icon");
    quote(out, ui_icon_name(icon));
    icon_id_json(out, icon, but->flag & BUT_ICON_PREVIEW);
  }
  if (!but->tip.is_empty()) {
    key(out, "tip");
    quote(out, but->tip);
  }
  /* What an empty text field shows (widget_draw_text). */
  if (ELEM(but->type, ButtonType::Text, ButtonType::SearchMenu)) {
    if (const char *placeholder = button_placeholder_get(but)) {
      key(out, "placeholder");
      quote(out, placeholder);
    }
  }
  /* A unit of the button's own, which takes precedence over its property's. */
  if (but->unit_type) {
    const char *unit = "";
    RNA_enum_identifier(rna_enum_property_unit_items, button_unit_type_get(but), &unit);
    key(out, "unit");
    quote(out, unit);
  }
  /* A grid view's preview item's name, which its tile shows (or its tooltip, where the tile hides it). */
  if (but->type == ButtonType::ViewItem) {
    if (const auto *item = dynamic_cast<const PreviewGridItem *>(static_cast<ButtonViewItem *>(but)->view_item)) {
      key(out, "label");
      quote(out, item->label);
    }
  }
  rect_json(out, but->rect);
  if (but->emboss != EmbossType::Emboss) {
    out << ",\"emboss\":\"" << EMBOSS[int(but->emboss)] << '"';
  }
  for (const auto &[name, set] : {std::pair{"disabled", bool(but->flag & BUT_DISABLED)}, {"inactive", bool(but->flag & BUT_INACTIVE)},
                                  {"selected", bool(but->flag & (UI_SELECT | UI_SELECT_DRAW))}, {"alert", bool(but->flag & BUT_REDALERT)},
                                  {"animated", bool(but->flag & BUT_ANIMATED)}, {"keyed", bool(but->flag & BUT_ANIMATED_KEY)},
                                  {"driven", bool(but->flag & BUT_DRIVEN)}, {"changed", bool(but->drawflag & BUT_ANIMATED_CHANGED)},
                                  {"overridden", bool(but->flag & BUT_OVERRIDDEN)}, {"submenu", bool(but->flag & BUT_ICON_SUBMENU)},
                                  {"text_left", bool(but->drawflag & BUT_TEXT_LEFT)}, {"text_right", bool(but->drawflag & BUT_TEXT_RIGHT)},
                                  {"icon_left", bool(but->drawflag & BUT_ICON_LEFT)}, {"invert", bool(but->drawflag & BUT_CHECKBOX_INVERT)},
                                  {"active_default", bool(but->flag & BUT_ACTIVE_DEFAULT)},
                                  {"renaming", but->type == ButtonType::Text && !but->rnaprop && bool(static_cast<const ButtonText *>(but)->rename_func)},
                                  {"activate_init", bool(but->flag & BUT_ACTIVATE_ON_INIT)},
                                  /* A search field's cross (but_icon_extra_is_visible_search_unlink). */
                                  {"clear", but->type == ButtonType::SearchMenu && (but->flag & BUT_VALUE_CLEAR) && !but->drawstr.empty()}})
  {
    if (set) {
      out << ",\"" << name << "\":true";
    }
  }
  if (const int align = but->drawflag & BUT_ALIGN) {
    out << ",\"aligned\":\"" << (align & BUT_ALIGN_TOP ? "T" : "") << (align & BUT_ALIGN_DOWN ? "B" : "")
        << (align & BUT_ALIGN_LEFT ? "L" : "") << (align & BUT_ALIGN_RIGHT ? "R" : "") << '"';
  }
  /* A node socket's link menu (uiTemplateNodeLink) shows the socket in its color (widget_draw_node_link_socket). */
  if (but->flag & BUT_NODE_LINK) {
    char color[32];
    SNPRINTF(color, ",\"node_link\":\"#%02x%02x%02x%02x\"", but->col[0], but->col[1], but->col[2], but->col[3]);
    out << color;
  }
  if (but->rnaprop) {
    rna_json(out, "rna", but->rnapoin, but->rnaprop, RNA_property_array_check(but->rnaprop) ? but->rnaindex : -1);
    if (ELEM(but->type, ButtonType::Row, ButtonType::ListRow, ButtonType::Tab)) {
      out << ",\"value\":" << but->hardmax;
    }
  }
  /* template_preview's preview, its only Extra button: the ID it shows. */
  else if (but->type == ButtonType::Extra && but->poin) {
    key(out, "preview");
    pointer_json(out, RNA_id_pointer_create(reinterpret_cast<ID *>(but->poin)));
  }
  else if (ELEM(but->type, ButtonType::Text, ButtonType::SearchMenu) && but->poin) {
    key(out, "value");
    quote(out, but->poin);
  }
  else if (but->poin && !but->menu_create_func && !but->block_create_func) {
    out << ",\"value\":" << json_number(button_value_get(but));
  }
  if (ELEM(but->type, ButtonType::Num, ButtonType::NumSlider)) {
    char range[160];
    SNPRINTF(range, ",\"min\":%.9g,\"max\":%.9g,\"soft_min\":%.9g,\"soft_max\":%.9g", json_number(but->hardmin), json_number(but->hardmax),
             json_number(but->softmin), json_number(but->softmax));
    out << range;
  }
  if (but->type == ButtonType::SearchMenu) {
    const ButtonSearch *search = static_cast<const ButtonSearch *>(but);
    if (search->rnasearchprop) {
      rna_json(out, "search", search->rnasearchpoin, search->rnasearchprop, -1);
    }
  }
  if (but->type == ButtonType::Decorator) {
    const ButtonDecorator *decorator = static_cast<const ButtonDecorator *>(but);
    if (decorator->decorated_rnaprop) {
      rna_json(out, "decorates", decorator->decorated_rnapoin, decorator->decorated_rnaprop, decorator->decorated_rnaindex);
    }
  }
  if (but->optype) {
    char idname[OP_MAX_TYPENAME];
    WM_operator_py_idname(idname, but->optype->idname);
    key(out, "operator");
    quote(out, idname);
    if (but->opptr) {
      key(out, "properties");
      out << operator_values_json(but->opptr);
    }
    out << ",\"context\":" << int(but->opcontext);
  }
  if (MenuType *mt = button_menutype_get(but)) {
    key(out, "menu");
    quote(out, mt->idname);
  }
  else if (PanelType *pt = button_popover_get(but)) {
    key(out, "popover");
    quote(out, pt->idname);
  }
  if (but->menu_create_func || but->block_create_func) {
    out << ",\"opens\":true";
  }
  out << '}';
}

/* A layout and what it holds; its size in UI units is its buttons' extent. */
static rctf node_json(std::ostringstream &out, const Node &node)
{
  if (node.kind == 0) {
    button_json(out, node.but);
    return node.but->rect;
  }
  std::ostringstream children;
  rctf rect;
  BLI_rctf_init_minmax(&rect);
  for (const size_t i : IndexRange(node.children.size())) {
    children << (i ? "," : "");
    const rctf child = node_json(children, node.children[i]);
    /* An empty item (a zero-width separator a layout leaves at its origin) has no extent. */
    if (BLI_rctf_is_valid(&child) && (BLI_rctf_size_x(&child) > 0.0f || BLI_rctf_size_y(&child) > 0.0f)) {
      BLI_rctf_union(&rect, &child);
    }
  }
  out << "{\"kind\":\"" << LAYOUT_KINDS[node.kind] << '"';
  if (node.align) {
    out << ",\"align\":true";
  }
  for (const auto &[name, value] : {std::pair{"active", node.active}, {"enabled", node.enabled}}) {
    if (!value) {
      out << ",\"" << name << "\":false";
    }
  }
  if (node.alert) {
    out << ",\"alert\":true";
  }
  if (node.alignment != LayoutAlign::Expand) {
    out << ",\"alignment\":\"" << ALIGNMENTS[int(node.alignment)] << '"';
  }
  if (!ELEM(node.emboss, EmbossType::Undefined, EmbossType::Emboss)) {
    out << ",\"emboss\":\"" << EMBOSS[int(node.emboss)] << '"';
  }
  char numbers[128] = "";
  if (node.scale[0] != 1.0f || node.scale[1] != 1.0f) {
    SNPRINTF(numbers, ",\"scale_x\":%.3g,\"scale_y\":%.3g", node.scale[0], node.scale[1]);
    out << numbers;
  }
  if (node.units[0] || node.units[1]) {
    SNPRINTF(numbers, ",\"units_x\":%.3g,\"units_y\":%.3g", node.units[0], node.units[1]);
    out << numbers;
  }
  if (BLI_rctf_is_valid(&rect)) {
    rect_json(out, rect);
  }
  out << ",\"children\":[" << children.str() << "]}";
  return rect;
}

static const char *root_kind(LayoutType type)
{
  switch (type) {
    case LayoutType::Header:
      return "row";
    case LayoutType::Menu:
      return "menu";
    default:
      return "column";
  }
}

/* A block's roots, as one tree per root, or its buttons as a column where it has no layout (a search popup's, which
 * template_common_search_menu places itself); forgets them. */
static void block_roots_json(std::ostringstream &out, const Block *block)
{
  auto found = recorded.find(block);
  if (found == recorded.end()) {
    out << "{\"kind\":\"column\",\"children\":[";
    for (const int64_t i : block->buttons_ptrs.index_range()) {
      out << (i ? "," : "");
      button_json(out, block->buttons_ptrs[i].get());
    }
    out << "]}";
    return;
  }
  for (const int64_t i : found->second.index_range()) {
    const Root &root = found->second[i];
    out << (i ? "," : "");
    std::ostringstream node;
    node_json(node, root.node);
    /* A root is a column (a header's a row): its kind is the root type's. */
    std::string json = node.str();
    const std::string kind = std::string("\"kind\":\"") + root_kind(root.type) + '"';
    json.replace(json.find("\"kind\":\"root\""), strlen("\"kind\":\"root\""), kind);
    out << json;
  }
  recorded.erase(found);
}

/* A block a region draws with its layout (region-draw.cc): its roots' trees as a JSON array, and their extent, or an
 * empty string for a block without a layout. */
std::string block_layout_json(const Block *block, rctf *r_rect)
{
  BLI_rctf_init_minmax(r_rect);
  auto found = recorded.find(block);
  if (found == recorded.end()) {
    return "";
  }
  std::ostringstream out;
  out << '[';
  for (const int64_t i : found->second.index_range()) {
    out << (i ? "," : "");
    const rctf rect = node_json(out, found->second[i].node);
    if (BLI_rctf_is_valid(&rect)) {
      BLI_rctf_union(r_rect, &rect);
    }
  }
  recorded.erase(found);
  return out.str() + ']';
}

/* The layouts recorded of blocks a region laid out and did not draw (a node out of view), which go with their region. */
void block_layouts_forget() { recorded.clear(); }

/* A number button a region's code places in a block without a layout (a channel's slider), as a row of its own. */
std::string number_layout_json(Button *but)
{
  std::ostringstream out;
  char scale[32];
  SNPRINTF(scale, "%.3g", BLI_rctf_size_y(&but->rect) / UI_UNIT_Y);
  out << "[{\"kind\":\"row\",\"scale_x\":1,\"scale_y\":" << scale;
  rect_json(out, but->rect);
  out << ",\"children\":[";
  button_json(out, but);
  out << "]}]";
  return out.str();
}

static std::string block_json(const Block *block, const char *kind)
{
  std::ostringstream out;
  out << "{\"kind\":\"" << kind << "\",\"name\":";
  quote(out, block->name);
  out << ",\"children\":[";
  block_roots_json(out, block);
  out << "]}";
  return out.str();
}

/* Menus and popups, each in a temporary region of the window's screen as Blender's popups are (popup_block_create's
 * region_temp_add, whose UI handler frees its blocks with it), never in the editor region whose context made them,
 * which frees its own blocks when it is drawn again. A menu is kept by its root, the menu it was opened from: opening
 * a menu frees only its own last regions and their sub-menus, so a menu still open elsewhere (the topbar's, while a
 * header draws its own) keeps its buttons. The operator popup (popup_menu_begin, popup_block_invoke, a properties dialog)
 * is one at a time. */
struct Popup {
  bool is_menu;
  std::string root;
  ARegion *region;
  /* An enum menu's items return their value through it to the button that opened it. */
  std::unique_ptr<PopupBlockHandle> handle;
  PointerRNA opener;
  PropertyRNA *opener_prop = nullptr;
  /* What a popup block's buttons read until the popup goes, and what frees it; whether one of them closed it. */
  void *arg = nullptr;
  FreeArgFunc arg_free = nullptr;
  bool closed = false;
};
static Vector<std::unique_ptr<Popup>> &popups()
{
  static Vector<std::unique_ptr<Popup>> list;
  return list;
}
static bScreen *window_screen(const bContext *C) { return WM_window_get_active_screen(CTX_wm_window(C)); }

static void popups_free(bContext *C, FunctionRef<bool(const Popup &)> which)
{
  popups().remove_if([&](const std::unique_ptr<Popup> &popup) {
    if (!which(*popup)) {
      return false;
    }
    for (const Block &block : popup->region->runtime->uiblocks) {
      recorded.erase(&block);
    }
    region_temp_remove(C, window_screen(C), popup->region);
    if (popup->arg_free) {
      popup->arg_free(popup->arg);
    }
    return true;
  });
}
static void menu_free(bContext *C, const StringRef root)
{
  popups_free(C, [&](const Popup &popup) { return popup.is_menu && popup.root == root; });
}
static void operator_popup_free(bContext *C)
{
  popups_free(C, [](const Popup &popup) { return !popup.is_menu; });
}

static Popup &popup_new(const bContext *C, const bool is_menu, const StringRef root)
{
  ARegion *region = region_temp_add(window_screen(C));
  region_handlers_add(&region->runtime->handlers);
  popups().append(std::make_unique<Popup>(Popup{is_menu, root, region, nullptr}));
  return *popups().last();
}
static Block *popup_block_new(const bContext *C, const char *name, EmbossType emboss, const bool is_menu, const StringRef root)
{
  layouts_forget();
  return block_begin(C, CTX_data_scene(C), CTX_wm_window(C), popup_new(C, is_menu, root).region, name, emboss);
}
static Block *menu_block_new(const bContext *C, const char *name, EmbossType emboss, const StringRef root)
{
  return popup_block_new(C, name, emboss, true, root);
}
static Popup *popup_of(const Block *block)
{
  for (std::unique_ptr<Popup> &popup : popups()) {
    if (BLI_findindex(&popup->region->runtime->uiblocks, block) != -1) {
      return popup.get();
    }
  }
  return nullptr;
}
static std::string menu_root(const Block *block)
{
  const Popup *popup = popup_of(block);
  return popup && popup->is_menu ? popup->root : block->name;
}

/* Panels. */

/* The context region, about to be laid out again. Its last blocks stay until the new ones replace them (block_region_set),
 * as when Blender redraws a region, so what the new blocks take over from them carries (a view's renaming,
 * AbstractView::update_from_old); layout_end frees those not replaced. It is shown (port-override: Bylonder's window
 * manager lays out the regions it draws, so it marks them visible, as ED_region_visibility_change_update would). */
static ARegion *region_drawn(bContext *C)
{
  ARegion *region = CTX_wm_region(C);
  layouts_forget();
  region->runtime->visible = true;
  return region;
}
/* The region laid out: its blocks the layout did not make again go, as after Blender's region draw. */
static void layout_end(bContext *C, ARegion *region) { blocklist_free_inactive(C, region); }

/* A panel and its sub-panels as a region drew them: its header, preset and body roots in the order drawn, then its
 * open sub-panels. */
static void panel_json(std::ostringstream &out, Panel *panel)
{
  PanelType *pt = panel->type;
  out << "{\"kind\":\"panel\",\"id\":";
  quote(out, pt->idname);
  key(out, "text");
  quote(out, panel->drawname ? panel->drawname : pt->label);
  out << ",\"closed\":" << (panel_is_closed(panel) ? "true" : "false");
  if (pt->flag & PANEL_TYPE_NO_HEADER) {
    out << ",\"hide_header\":true";
  }
  if (pt->category[0]) {
    key(out, "category");
    quote(out, pt->category);
  }
  /* The block's roots: a preset and a header when the type draws them, then the body when open. */
  out << ",\"parts\":[";
  const bool header = pt->draw_header && !(pt->flag & PANEL_TYPE_NO_HEADER);
  const bool preset = pt->draw_header_preset && !(pt->flag & PANEL_TYPE_NO_HEADER);
  if (panel->runtime->block) {
    Vector<std::string> parts;
    if (preset) {
      parts.append("preset");
    }
    if (header) {
      parts.append("header");
    }
    parts.append("body");
    auto found = recorded.find(panel->runtime->block);
    if (found != recorded.end()) {
      for (const int64_t i : found->second.index_range()) {
        out << (i ? "," : "") << "{\"part\":\"" << (i < parts.size() ? parts[i] : "body") << "\",\"layout\":";
        node_json(out, found->second[i].node);
        out << '}';
      }
      recorded.erase(found);
    }
  }
  /* Layout panels (layout.panel), in the order their headers come: what opens each. */
  out << "],\"layout_panels\":[";
  for (const int64_t i : panel->runtime->layout_panels.headers.index_range()) {
    const LayoutPanelHeader &header = panel->runtime->layout_panels.headers[i];
    PointerRNA owner = header.open_owner_ptr;
    out << (i ? "," : "") << "{\"pointer\":";
    pointer_json(out, owner);
    out << ",\"prop\":";
    quote(out, header.open_prop_name);
    out << ",\"open\":" << (RNA_boolean_get(&owner, header.open_prop_name.c_str()) ? "true" : "false") << '}';
  }
  out << "],\"children\":[";
  bool first = true;
  for (Panel &child : panel->children) {
    if (child.type && panel_is_active(&child) && child.runtime->block) {
      out << (first ? "" : ",");
      panel_json(out, &child);
      first = false;
    }
  }
  out << "]}";
}

/* The context region's panels as Blender's region lays them out (its type's layout: buttons_main_region_layout for
 * the Properties editor, ED_region_panels_layout for a sidebar), in their order, with the region's categories (a
 * sidebar's tabs) and the one shown: { category, categories, panels }. Blocks stay until the region's next layout. */
/* A region without a size yet (one a view just made, before the page sized it) is not laid out, as Blender draws no
 * such region: its layout would divide by its size. */
static bool region_sized(const bContext *C)
{
  const ARegion *region = CTX_wm_region(C);
  return region && region->winx > 0 && region->winy > 0;
}

EXPORT(ui_region_panels) const char *ui_region_panels(bContext *C)
{
  static std::string json;
  if (!region_sized(C)) {
    return "{\"category\":\"\",\"categories\":[],\"panels\":[]}";
  }
  ARegion *region = region_drawn(C);
  if (region->runtime->type->layout) {
    region->runtime->type->layout(C, region);
  }
  else {
    /* A region type without a layout callback lays its panels out in its draw, as this
     * (buttons_navigation_bar_region_draw, graph_buttons_region_draw). */
    if (region->regiontype == RGN_TYPE_NAV_BAR && CTX_wm_space_properties(C)) {
      buttons_context_compute(C, CTX_wm_space_properties(C));
      for (PanelType &pt : region->runtime->type->paneltypes) {
        pt.flag |= PANEL_TYPE_LAYOUT_VERT_BAR;
      }
    }
    ED_region_panels_layout(C, region);
  }
  layout_end(C, region);
  Vector<Panel *> panels;
  for (Panel &panel : region->panels) {
    if (panel.type && panel_is_active(&panel) && panel.runtime->block) {
      panels.append(&panel);
    }
  }
  std::stable_sort(panels.begin(), panels.end(), [](Panel *a, Panel *b) { return a->sortorder < b->sortorder; });
  std::ostringstream out;
  out << "{\"category\":";
  quote(out, region->runtime->category ? region->runtime->category : "");
  out << ",\"categories\":[";
  bool first = true;
  for (const PanelCategoryDyn &category : region->runtime->panels_category) {
    out << (first ? "" : ",");
    quote(out, category.idname);
    first = false;
  }
  out << "],\"panels\":[";
  for (const int64_t i : panels.index_range()) {
    out << (i ? "," : "");
    panel_json(out, panels[i]);
  }
  out << "]}";
  json = out.str();
  return json.c_str();
}

/* Shows a category (a sidebar's tab) of the context region, as clicking its tab does. */
EXPORT(ui_category_set) void ui_category_set(bContext *C, const char *idname)
{
  panel_category_active_set(CTX_wm_region(C), idname);
}

/* Opens or closes a panel of the context region (as clicking its header does), by its type's idname. */
EXPORT(ui_panel_closed_set) void ui_panel_closed_set(bContext *C, const char *idname, bool closed)
{
  std::function<Panel *(ListBaseT<Panel> &)> find = [&](ListBaseT<Panel> &panels) -> Panel * {
    for (Panel &panel : panels) {
      if (panel.type && STREQ(panel.type->idname, idname)) {
        return &panel;
      }
      if (Panel *child = find(panel.children)) {
        return child;
      }
    }
    return nullptr;
  };
  if (Panel *panel = find(CTX_wm_region(C)->panels)) {
    SET_FLAG_FROM_TEST(panel->flag, closed, PNL_CLOSED);
  }
}

/* A laid out region's blocks as a JSON array. */
static const char *region_blocks_json(bContext *C, ARegion *region, const char *kind)
{
  static std::string json;
  layout_end(C, region);
  std::ostringstream out;
  out << '[';
  bool first = true;
  for (Block &block : region->runtime->uiblocks) {
    out << (first ? "" : ",");
    out << block_json(&block, kind);
    first = false;
  }
  out << ']';
  json = out.str();
  return json.c_str();
}

/* The context region's header as Blender lays it out (ED_region_header_layout: each header type's draw), as a JSON
 * array of rows. */
EXPORT(ui_region_header) const char *ui_region_header(bContext *C)
{
  ARegion *region = region_drawn(C);
  ED_region_header_layout(C, region);
  return region_blocks_json(C, region, "header");
}

/* The context region laid out by its type (ED_region_do_layout: the asset shelf's grid of assets), as a JSON array of
 * its blocks. */
EXPORT(ui_region_layout) const char *ui_region_layout(bContext *C)
{
  if (!region_sized(C)) {
    return "[]";
  }
  ARegion *region = region_drawn(C);
  ED_region_do_layout(C, region);
  return region_blocks_json(C, region, "region");
}


/* Node bodies. */

/* Menus and popovers. */

/* The block ended in the context it was made in, where its operator buttons poll. */
static std::string menu_json(const bContext *C, Block *block)
{
  block_end(C, block);
  return block_json(block, "menu");
}

/* A layout a menu draws into (as popup_menu_begin's), in a block of its own. */
static Layout &menu_layout(const bContext *C, Block *block)
{
  return block_layout(block, LayoutDirection::Vertical, LayoutType::Menu, 0, 0, 200, 0, UI_MENU_PADDING, style_get_dpi());
}

/* How the next menus are laid out: for a search, as menu search lays out each menu it lists
 * (interface_template_search_menu.cc: the context's is_menu_search, which menus that draw differently in a search
 * read), and as a popup (wm.call_menu), whose operators execute (ui_popup_menu_create_block). */
enum { MENU_SEARCH = 1 << 0, MENU_POPUP = 1 << 1 };
static int menu_mode = 0;
EXPORT(ui_menu_mode_set) void ui_menu_mode_set(int mode) { menu_mode = mode; }
static void menu_draw_context(bContext *C, FunctionRef<void()> draw)
{
  static const bContextStore search_store = [] {
    bContextStore store;
    store.entries.append({"is_menu_search", true});
    return store;
  }();
  const bContextStore *previous = CTX_store_get(C);
  if (menu_mode & MENU_SEARCH) {
    CTX_store_set(C, &search_store);
  }
  draw();
  CTX_store_set(C, previous);
}

/* A menu type drawn as its menu shows it (menutype_draw: its poll, draw and the draw functions added to it), or an
 * empty string for a menu type Blender does not have. The menus before it go. */
EXPORT(ui_menu) const char *ui_menu(bContext *C, const char *name)
{
  static std::string json;
  MenuType *mt = WM_menutype_find(name, false);
  if (!mt) {
    return "";
  }
  menu_free(C, name);
  Block *block = menu_block_new(C, name, EmbossType::Pulldown, name);
  Layout &layout = menu_layout(C, block);
  if (menu_mode & MENU_POPUP) {
    layout.operator_context_set(wm::OpCallContext::ExecRegionWin);
  }
  menu_draw_context(C, [&] { menutype_draw(C, mt, &layout); });
  block_layout_resolve(block);
  json = menu_json(C, block);
  return json.c_str();
}
EXPORT(menu_type_label) const char *menu_type_label(const char *name)
{
  MenuType *mt = WM_menutype_find(name, false);
  return mt ? mt->label : "";
}

/* What a button opens (a menu, a popover, an enum's items, a block), drawn by the button's own function as Blender's
 * popup does (popup_block_create's create functions), as a menu tree. Menus opened before from the same menu stay,
 * as sub-menus stay open. */
/* Whether a button JS names is still one of a live block's: the context region's, or any region of the window's screen,
 * its areas' or its menus' and popups'. A layout drawn again frees the buttons a page may still show, so a click on one
 * is dropped rather than read from freed memory. */
static Button *button_find(const bContext *C, const FunctionRef<bool(const Button &)> matches)
{
  const auto in_region = [&](const ARegion &region) -> Button * {
    for (const Block &block : region.runtime->uiblocks) {
      for (const std::unique_ptr<Button> &held : block.buttons_ptrs) {
        if (matches(*held)) {
          return held.get();
        }
      }
    }
    return nullptr;
  };
  if (const ARegion *region = CTX_wm_region(C)) {
    if (Button *but = in_region(*region)) {
      return but;
    }
  }
  const bScreen *screen = window_screen(C);
  for (const ScrArea &area : screen->areabase) {
    for (const ARegion &region : area.regionbase) {
      if (Button *but = in_region(region)) {
        return but;
      }
    }
  }
  for (const ARegion &region : screen->regionbase) {
    if (Button *but = in_region(region)) {
      return but;
    }
  }
  return nullptr;
}
static bool button_live(const bContext *C, const Button *but)
{
  return button_find(C, [&](const Button &each) { return &each == but; }) != nullptr;
}

EXPORT(ui_button_menu) const char *ui_button_menu(bContext *C, Button *but)
{
  if (!button_live(C, but)) {
    return "";
  }
  static std::string json;
  const std::string root = menu_root(but->block);
  if (PanelType *pt = button_popover_get(but)) {
    Block *block = menu_block_new(C, pt->idname, EmbossType::Emboss, root);
    Layout &layout = block_layout(block, LayoutDirection::Vertical, LayoutType::Panel, 0, 0, UI_POPOVER_WIDTH_UNITS * UI_UNIT_X, 0,
                                  0, style_get_dpi());
    if (but->context) {
      layout.context_copy(but->context);
    }
    /* Its sub-panels too (Viewport Shading's Lighting, Color, Background and Options), as Blender's popover draws it. */
    menu_draw_context(C, [&] { UI_paneltype_draw(C, pt, &layout); });
    block_layout_resolve(block);
    json = menu_json(C, block);
  }
  else if (but->menu_create_func) {
    Block *block = menu_block_new(C, but->str.c_str(), EmbossType::Pulldown, root);
    if (but->type == ButtonType::Menu && but->rnaprop && RNA_property_type(but->rnaprop) == PROP_ENUM) {
      Popup &popup = *popup_of(block);
      popup.handle = std::make_unique<PopupBlockHandle>();
      popup.handle->region = popup.region;
      popup.opener = but->rnapoin;
      popup.opener_prop = but->rnaprop;
      block->handle = popup.handle.get();
    }
    /* The button's context goes with what it opens (ui_popup_menu_create_block): a collection's sub-menu of Move to
     * Collection reads its collection from it. */
    Layout &layout = menu_layout(C, block);
    if (but->context) {
      layout.context_copy(but->context);
    }
    menu_draw_context(C, [&] { but->menu_create_func(C, &layout, but->poin); });
    block_layout_resolve(block);
    json = menu_json(C, block);
  }
  else if (but->block_create_func) {
    Block *block = but->block_create_func(C, popup_new(C, true, root).region, but->poin ? static_cast<void *>(but->poin) : but->func_argN);
    if (block_layout_needs_resolving(block)) {
      block_layout_resolve(block);
    }
    json = menu_json(C, block);
  }
  else {
    json = "";
  }
  return json.c_str();
}

/* Presses a button as Blender applies one (interface_handlers.cc's apply_but and its functions after): a toggle flips
 * (or takes `value`, 0 or 1), a row button sets its value, then its functions, its block's and its RNA property's
 * update run. Operator buttons are run by JS by their operator. Returns the toggle's state after. */
static void button_applied(bContext *C, Button *but)
{
  if (but->func) {
    but->func(C, but->func_arg1, but->func_arg2);
  }
  if (but->apply_func) {
    but->apply_func(*C);
  }
  if (but->funcN) {
    but->funcN(C, but->func_argN, but->func_arg2);
  }
  if (but->block->func) {
    but->block->func(C, but->block->func_arg1, but->block->func_arg2);
  }
  if (but->block->handle_func) {
    but->block->handle_func(C, but->block->handle_func_arg, but->retval);
  }
  if (but->rnaprop) {
    RNA_property_update(C, &but->rnapoin, but->rnaprop);
  }
}
/* A button's context store (but->context) as the context's while this lives, copied as ui_apply_but_funcs_after copies it:
 * what runs may open a popup in the button's place, which frees the button's. */
struct ButtonContext {
  bContext *C;
  const bContextStore *previous;
  /* A trap, which unwinds nothing here, leaves it. */
  std::unique_ptr<const bContextStore> store;

  ButtonContext(bContext *C, const bContextStore *context)
      : C(C), previous(CTX_store_get(C)), store(context ? std::make_unique<const bContextStore>(*context) : nullptr)
  {
    if (store) {
      CTX_store_set(C, store.get());
    }
  }
  ~ButtonContext() { CTX_store_set(C, previous); }
};
EXPORT(ui_button_press) int ui_button_press(bContext *C, Button *but, int value)
{
  if (!button_live(C, but)) {
    return 0;
  }
  if (is_toggle(but)) {
    /* A flag's bit (a channel's expander) in its number, as apply_but_TOG sets it. */
    const int flags = but->bit ? int(button_value_get(but)) : 0;
    const bool on = value >= 0 ? value != 0 : but->bit ? !UI_BITBUT_TEST(flags, but->bitnr) : button_value_get(but) == 0.0;
    button_value_set(but, !but->bit ? double(on) : on ? UI_BITBUT_VALUE_ENABLED(flags, but->bitnr) : UI_BITBUT_VALUE_DISABLED(flags, but->bitnr));
  }
  else if (ELEM(but->type, ButtonType::Row, ButtonType::ListRow, ButtonType::Tab)) {
    button_value_set(but, but->hardmax);
  }
  else if (but->type == ButtonType::ButMenu) {
    button_value_set(but, double(but->retval));
  }
  else if (but->type == ButtonType::ViewItem) {
    /* As a click activates a view's item (interface_handlers.cc force_activate_view_item_but). */
    const ButtonContext context(C, but->context);
    static_cast<ButtonViewItem *>(but)->view_item->activate(*C);
  }
  button_applied(C, but);
  /* What it ran (a property's update) may have opened a popup in the button's place. */
  if (!button_live(C, but)) {
    return 0;
  }
  button_update(but);
  /* A menu item's value goes to the menu button that opened it (handle_button_return_submenu), by what it edits: its
   * region may have drawn again since. */
  if (but->type == ButtonType::ButMenu && but->block->handle) {
    const Popup *popup = popup_of(but->block);
    Button *opener = button_find(C, [&](const Button &each) {
      return each.type == ButtonType::Menu && each.rnaprop == popup->opener_prop && each.rnapoin.data == popup->opener.data;
    });
    if (opener) {
      button_value_set(opener, double(but->block->handle->retvalue));
      button_applied(C, opener);
      button_update(opener);
    }
  }
  return (but->flag & UI_SELECT) ? 1 : 0;
}
/* A double click on a view's item: its renaming begins, where it can be renamed (do_but_VIEW_ITEM). Its layout then
 * has the rename field in its place. */
EXPORT(ui_button_rename) bool ui_button_rename(bContext *C, Button *but)
{
  if (!button_live(C, but) || but->type != ButtonType::ViewItem) {
    return false;
  }
  AbstractViewItem &item = *static_cast<ButtonViewItem *>(but)->view_item;
  if (!view_item_can_rename(item)) {
    return false;
  }
  view_item_begin_rename(item);
  return true;
}
/* A view's item dragged: what its drag controller starts (view_item_drag_start, as do_but_VIEW_ITEM starts it once
 * the press moves past the drag threshold), which is an operator call (an asset shelf's drag operator, the pose
 * library's Blend Pose Asset) handed to the page's window manager to invoke from the drag: JSON { operator,
 * properties }, or an empty string. */
EXPORT(ui_view_item_drag) const char *ui_view_item_drag(bContext *C, Button *but)
{
  static std::string json;
  json.clear();
  if (!button_live(C, but) || but->type != ButtonType::ViewItem) {
    return "";
  }
  operator_call_handover = [](wmOperatorType *ot, PointerRNA *properties) {
    char idname[OP_MAX_TYPENAME];
    WM_operator_py_idname(idname, ot->idname);
    json = std::string("{\"operator\":\"") + idname + "\",\"properties\":" + operator_values_json(properties) + "}";
  };
  const ButtonContext context(C, but->context);
  view_item_drag_start(*C, *static_cast<ButtonViewItem *>(but)->view_item);
  operator_call_handover = nullptr;
  return json.c_str();
}

/* A view's item's context menu (ui_popup_context_menu_for_button: its build_context_menu, in the item's context), as a
 * menu tree. */
EXPORT(ui_view_item_context_menu) const char *ui_view_item_context_menu(bContext *C, Button *but)
{
  static std::string json;
  if (!button_live(C, but) || but->type != ButtonType::ViewItem) {
    return "";
  }
  Block *block = menu_block_new(C, __func__, EmbossType::Pulldown, menu_root(but->block));
  Layout &layout = menu_layout(C, block);
  if (but->context) {
    layout.context_copy(but->context);
  }
  {
    const ButtonContext context(C, but->context);
    static_cast<ButtonViewItem *>(but)->view_item->build_context_menu(*C, layout.column(false));
  }
  block_layout_resolve(block);
  json = menu_json(C, block);
  return json.c_str();
}
/* An operator button pressed, as ui_apply_but_funcs_after runs it: its operator in the button's context with the button
 * active (template_ID's New assigns what it makes to the template's property), then the button's functions. Returns the
 * operator's wmOperatorStatus. */
EXPORT(ui_button_operator) int ui_button_operator(bContext *C, Button *but)
{
  if (!button_live(C, but)) {
    return int(OPERATOR_CANCELLED);
  }
  but->flag |= BUT_ACTIVE_OVERRIDE;
  wmOperatorStatus status;
  {
    const ButtonContext context(C, but->context);
    status = WM_operator_name_call_ptr(C, but->optype, but->opcontext, but->opptr, nullptr);
  }
  /* The operator may have opened a popup in the button's place, which frees the menu that held it. */
  if (button_live(C, but)) {
    but->flag &= ~BUT_ACTIVE_OVERRIDE;
    button_applied(C, but);
  }
  return int(status);
}
/* The context store a button's layout gave it (context_pointer_set: a panel's point cache, a modifier) made the
 * context's, for its operator run by the page's registry, until ui_button_context_pop takes the last one back. */
static Vector<std::unique_ptr<ButtonContext>> &button_contexts()
{
  static Vector<std::unique_ptr<ButtonContext>> pushed;
  return pushed;
}
EXPORT(ui_button_context_push) void ui_button_context_push(bContext *C, Button *but)
{
  button_contexts().append(std::make_unique<ButtonContext>(C, button_live(C, but) ? but->context : nullptr));
}
EXPORT(ui_button_context_pop) void ui_button_context_pop() { button_contexts().remove_last(); }
/* After JS set a property button's value through RNA: its functions, as after a press. */
EXPORT(ui_button_applied) void ui_button_applied(bContext *C, Button *but)
{
  if (button_live(C, but)) {
    button_applied(C, but);
  }
}
/* A number or text button without RNA (a value of Blender's code, but->poin): set as the button sets it. */
EXPORT(ui_button_value_set) void ui_button_value_set(bContext *C, Button *but, double value)
{
  if (!button_live(C, but)) {
    return;
  }
  button_value_set(but, value);
  button_applied(C, but);
}
EXPORT(ui_button_text_set) void ui_button_text_set(bContext *C, Button *but, const char *text)
{
  if (!button_live(C, but)) {
    return;
  }
  const std::string old = but->poin ? but->poin : "";
  if (but->rnaprop || but->poin) {
    button_string_set(C, but, text);
  }
  if (but->type == ButtonType::Text) {
    ButtonText *text_but = static_cast<ButtonText *>(but);
    if (text_but->rename_func) {
      text_but->rename_func(*C, old);
    }
  }
  button_applied(C, but);
}

/* Searches. */

/* A search button's items, as its update function adds them (search_item_add, linked with --wrap), for the page's
 * search popup in place of Blender's search box region (interface_region_search.cc). */
struct SearchItem {
  std::string name;
  void *poin;
  int icon;
  int flag;
};
static Vector<SearchItem> *listed = nullptr;
static Vector<SearchItem> search_items(bContext *C, ButtonSearch *but, const char *text)
{
  /* What the update function is given: an empty SearchItems (zeroed), whose items the wrap takes. */
  alignas(8) static char empty[256] = {};
  Vector<SearchItem> items;
  listed = &items;
  but->items_update_fn(C, but->arg, text, reinterpret_cast<SearchItems *>(empty), !*text);
  listed = nullptr;
  return items;
}

}  // namespace blender::ui

#define SEARCH_ITEM_ADD _ZN7blender2ui15search_item_addEPNS0_11SearchItemsENS_9StringRefEPviih
extern "C" bool WRAP(__real_, SEARCH_ITEM_ADD)(ui::SearchItems *items, StringRef name, void *poin, int iconid, int but_flag,
                                                uint8_t name_prefix_offset);
/* port-override: while the page lists a search's items, they are taken instead of written into a search box. */
extern "C" bool WRAP(__wrap_, SEARCH_ITEM_ADD)(ui::SearchItems *items, StringRef name, void *poin, int iconid, int but_flag,
                                                uint8_t name_prefix_offset)
{
  if (!ui::listed) {
    return WRAP(__real_, SEARCH_ITEM_ADD)(items, name, poin, iconid, but_flag, name_prefix_offset);
  }
  ui::listed->append({name.drop_prefix(name_prefix_offset), poin, iconid, but_flag});
  return true;
}

namespace blender::ui {

static ButtonSearch *searchable(const bContext *C, Button *but)
{
  return button_live(C, but) && but->type == ButtonType::SearchMenu && static_cast<ButtonSearch *>(but)->items_update_fn ?
             static_cast<ButtonSearch *>(but) :
             nullptr;
}

/* A search button's items for `text`, as its search box lists them: [{ name, icon, disabled, active }], or an empty
 * string for a button without a search function. */
EXPORT(ui_button_search) const char *ui_button_search(bContext *C, Button *but, const char *text)
{
  static std::string json;
  ButtonSearch *search = searchable(C, but);
  if (!search) {
    return "";
  }
  std::ostringstream out;
  out << '[';
  bool first = true;
  for (const SearchItem &item : search_items(C, search, text)) {
    out << (first ? "{\"name\":" : ",{\"name\":");
    first = false;
    quote(out, item.name);
    if (item.icon) {
      key(out, "icon");
      quote(out, ui_icon_name(item.icon));
      icon_id_json(out, item.icon, false);
    }
    if (item.flag & BUT_DISABLED) {
      out << ",\"disabled\":true";
    }
    if (item.poin && item.poin == search->item_active) {
      out << ",\"active\":true";
    }
    out << '}';
  }
  out << ']';
  json = out.str();
  return json.c_str();
}

/* The search's item `index` for `text` chosen, as its search box applies it (searchbox_apply): the button's functions
 * run with the item (template_ID's assigns the ID). */
EXPORT(ui_button_search_apply) void ui_button_search_apply(bContext *C, Button *but, const char *text, int index)
{
  ButtonSearch *search = searchable(C, but);
  if (!search) {
    return;
  }
  const Vector<SearchItem> items = search_items(C, search, text);
  if (index < 0 || index >= items.size() || (items[index].flag & BUT_DISABLED)) {
    return;
  }
  but->func_arg2 = items[index].poin;
  button_applied(C, but);
}

/* Popups. */


/* port-override: a popup menu Blender's code builds (popup_menu_begin to popup_menu_end) is drawn by Bylonder's window
 * manager: its block is laid out by Blender and handed over as the invoke's popup. */
struct PopupMenu {
  Block *block;
  Layout *layout;
  std::string title;
};
PopupMenu *popup_menu_begin_ex(bContext *C, const char *title, const char *block_name, int /*icon*/)
{
  operator_popup_free(C);
  Block *block = popup_block_new(C, block_name, EmbossType::Pulldown, false, "");
  return MEM_new<PopupMenu>(__func__, block, &menu_layout(C, block), title);
}
PopupMenu *popup_menu_begin(bContext *C, const char *title, int icon) { return popup_menu_begin_ex(C, title, __func__, icon); }
Layout *popup_menu_layout(PopupMenu *pup) { return pup->layout; }
void popup_menu_end(bContext *C, PopupMenu *pup)
{
  block_layout_resolve(pup->block);
  popup_layout_open(pup->title, menu_json(C, pup->block));
  MEM_delete(pup);
}
bool popup_menu_end_or_cancel(bContext *C, PopupMenu *pup)
{
  if (pup->layout->items().is_empty()) {
    MEM_delete(pup);
    return false;
  }
  popup_menu_end(C, pup);
  return true;
}

/* port-override: a popup block Blender's code makes and places itself (node.find_node's search, font.text_insert_unicode's
 * dialog) is drawn by Bylonder's window manager too: made in a popup's region and handed over as the invoke's popup, which
 * the page closes once one of its buttons did (ui_popup_closed). */
void popup_block_invoke_ex(bContext *C, BlockCreateFunc func, void *arg, FreeArgFunc arg_free, const bool /*can_refresh*/,
                           StructRNA * /*srna_owner*/)
{
  operator_popup_free(C);
  Popup &popup = popup_new(C, false, "");
  popup.arg = arg;
  popup.arg_free = arg_free;
  Block *block = func(C, popup.region, arg);
  if (block_layout_needs_resolving(block)) {
    block_layout_resolve(block);
  }
  popup_layout_open("", menu_json(C, block));
}
void popup_block_invoke(bContext *C, BlockCreateFunc func, void *arg, FreeArgFunc arg_free, StructRNA *srna_owner)
{
  popup_block_invoke_ex(C, func, arg, arg_free, true, srna_owner);
}
void popup_block_close(bContext *C, wmWindow * /*win*/, Block *block)
{
  if (Popup *popup = popup_of(block)) {
    popup->closed = true;
  }
  ED_workspace_status_text(C, nullptr);
}
EXPORT(ui_popup_closed) bool ui_popup_closed()
{
  const auto *open = std::find_if(popups().begin(), popups().end(), [](const std::unique_ptr<Popup> &popup) { return !popup->is_menu; });
  return open == popups().end() || (*open)->closed;
}

/* port-override: a panel Blender's code opens as a popup (wm.call_panel, a step of node.join_named; the drivers' popover)
 * is opened by the page as its own wm.call_panel does. */
wmOperatorStatus popover_panel_invoke(bContext *C, const char *idname, const bool keep_open, ReportList *reports)
{
  PanelType *pt = WM_paneltype_find(idname, true);
  if (!pt) {
    BKE_reportf(reports, RPT_ERROR, "Panel \"%s\" not found", idname);
    return OPERATOR_CANCELLED;
  }
  if (pt->poll && !pt->poll(C, pt)) {
    return OPERATOR_CANCELLED | OPERATOR_PASS_THROUGH;
  }
  popup_panel_open(idname, keep_open);
  return OPERATOR_INTERFACE;
}

/* An operator's properties as its dialog draws them (template_operator_property_buts, as its type's ui or its
 * visible properties), on the operator's own properties, which JS edits in place: a menu tree. */
std::string operator_props_layout(bContext *C, wmOperator *op)
{
  operator_popup_free(C);
  Block *block = popup_block_new(C, op->type->idname, EmbossType::Emboss, false, "");
  /* An operator's ui may use layout panels (the importers' and exporters'), which need a panel, as wm_operators.cc's dialogs give. */
  popup_dummy_panel_set(popup_of(block)->region, block, op->idname);
  Layout &layout = block_layout(block, LayoutDirection::Vertical, LayoutType::Panel, 0, 0, 15 * UI_UNIT_X, 0, 0, style_get_dpi());
  layout.use_property_split_set(true);
  layout.use_property_decorate_set(false);
  uiTemplateOperatorPropertyButs(C, &layout, op, BUT_LABEL_ALIGN_NONE, 0);
  block_layout_resolve(block);
  return menu_json(C, block);
}

}  // namespace blender::ui

