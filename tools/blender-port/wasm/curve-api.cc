/* Blender's Curve and Text objects in the module's Main (main-api.cc makes them with main_object_add, OB_CURVES_LEGACY
 * or OB_FONT): their splines and text in and out (the edit data in Edit Mode, which the overlay draws), which Main's
 * depsgraph evaluates to the mesh Blender draws (main-api.cc object_mesh_eval). Settings are written by JS at their DNA
 * offsets (dna-curves.json). Fonts are VFont IDs in the Main, or Blender's built-in font (bfont.pfb, embedded as
 * Blender's datatoc embeds it). */
#include "BKE_context.hh"
#include "BKE_curve.hh"
#include "BKE_curveprofile.h"
#include "BKE_global.hh"
#include "BKE_lib_id.hh"
#include "BKE_main.hh"
#include "BKE_object_types.hh"
#include "BKE_vfont.hh"
#include "BKE_vfontdata.hh"
#include "BLI_listbase.h"
#include "BLI_math_rotation.h"
#include "BLI_string_utf8.h"
#include "BLI_vector.hh"
#include "DEG_depsgraph.hh"
#include "DEG_depsgraph_build.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_curve_types.h"
#include "DNA_curveprofile_types.h"
#include "DNA_object_types.h"
#include "DNA_vfont_types.h"
#include "ED_curve.hh"
#include "ED_screen.hh"
#include "MEM_guardedalloc.h"

#include <string>

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

extern const char datatoc_bfont_pfb[];
extern const int datatoc_bfont_pfb_size;

/* Blender's blenfont, built for text objects with its BLF_ functions renamed vfont_BLF_ (manifest.json), as the
 * interface's BLF_ functions are region-draw.cc's. */
namespace blender {
int vfont_BLF_init();
}

/* As Blender's main sets fonts up before any data is made (BLF_init, BKE_vfont_builtin_register); types_ensure
 * (modifier-api.cc) calls it. */
void fonts_init()
{
  vfont_BLF_init();
  BKE_vfont_builtin_register(datatoc_bfont_pfb, datatoc_bfont_pfb_size);
}

static Curve &curve_of(Object *ob) { return *id_cast<Curve *>(ob->data); }

/* Splines as ints and floats: per spline NURB_INTS ints, then per point BEZT_INTS ints and BEZT_FLOATS floats for a
 * Bezier spline, else BP_INTS and BP_FLOATS. */
enum { NURB_INTS = 15, BEZT_INTS = 6, BEZT_FLOATS = 12, BP_INTS = 2, BP_FLOATS = 7 };

struct NurbsHeader {
  int nurbs_num, ints_num, floats_num;
  const int *ints;
  const float *floats;
  /* The active spline and point (Curve.actnu, Curve.actvert). */
  int actnu, actvert;
};

/* The edit splines in Edit Mode, else the curve's. */
static ListBaseT<Nurb> &nurbs_of(Object *ob) { return *BKE_curve_nurbs_get(&curve_of(ob)); }

/* The editor wrote into an object's Curve, which the depsgraph evaluates again. */
static void data_changed(Object *ob) { DEG_id_tag_update(static_cast<ID *>(ob->data), ID_RECALC_GEOMETRY); }

/* The splines in curve_nurbs_set's layout, valid until the next call. */
EXPORT(curve_nurbs_get) const NurbsHeader *curve_nurbs_get(Object *ob)
{
  static NurbsHeader header;
  static Vector<int> ints;
  static Vector<float> floats;
  ints.clear();
  floats.clear();
  int nurbs_num = 0;
  for (const Nurb &nu : nurbs_of(ob)) {
    ints.extend({nu.type, nu.flag, nu.pntsu, nu.pntsv, nu.orderu, nu.orderv, nu.resolu, nu.resolv, nu.flagu, nu.flagv, nu.mat_nr, nu.hide,
                 nu.charidx, nu.tilt_interp, nu.radius_interp});
    if (nu.bezt) {
      for (const BezTriple &bezt : Span(nu.bezt, nu.pntsu)) {
        ints.extend({bezt.h1, bezt.h2, bezt.f1, bezt.f2, bezt.f3, bezt.hide});
        floats.extend(Span(&bezt.vec[0][0], 9));
        floats.extend({bezt.tilt, bezt.weight, bezt.radius});
      }
    }
    else {
      for (const BPoint &bp : Span(nu.bp, nu.pntsu * nu.pntsv)) {
        ints.extend({bp.f1, bp.hide});
        floats.extend(Span(bp.vec, 4));
        floats.extend({bp.tilt, bp.weight, bp.radius});
      }
    }
    nurbs_num++;
  }
  const Curve &cu = curve_of(ob);
  header = {nurbs_num, int(ints.size()), int(floats.size()), ints.data(), floats.data(), cu.actnu, cu.actvert};
  return &header;
}

/* Replaces the splines (the edit splines in Edit Mode), their knots calculated as reading a file does. */
EXPORT(curve_nurbs_set) void curve_nurbs_set(Object *ob, int nurbs_num, const int *ints, const float *floats, int actnu, int actvert)
{
  ListBaseT<Nurb> &nurbs = nurbs_of(ob);
  BKE_nurbList_free(&nurbs);
  for (int n = 0; n < nurbs_num; n++) {
    Nurb *nu = MEM_new<Nurb>(__func__);
    nu->type = eNurbType(ints[0]);
    nu->flag = eNurbFlag(ints[1]);
    nu->pntsu = ints[2];
    nu->pntsv = ints[3];
    nu->orderu = short(ints[4]);
    nu->orderv = short(ints[5]);
    nu->resolu = short(ints[6]);
    nu->resolv = short(ints[7]);
    nu->flagu = eNurbKnotFlag(ints[8]);
    nu->flagv = eNurbKnotFlag(ints[9]);
    nu->mat_nr = short(ints[10]);
    nu->hide = short(ints[11]);
    nu->charidx = ints[12];
    nu->tilt_interp = short(ints[13]);
    nu->radius_interp = short(ints[14]);
    ints += NURB_INTS;
    if (nu->type == CU_BEZIER) {
      nu->bezt = MEM_new_array_zeroed<BezTriple>(nu->pntsu, __func__);
      for (BezTriple &bezt : MutableSpan(nu->bezt, nu->pntsu)) {
        bezt.h1 = eBezTriple_Handle(ints[0]);
        bezt.h2 = eBezTriple_Handle(ints[1]);
        bezt.f1 = eBezTriple_Flag(ints[2]);
        bezt.f2 = eBezTriple_Flag(ints[3]);
        bezt.f3 = eBezTriple_Flag(ints[4]);
        bezt.hide = char(ints[5]);
        std::copy_n(floats, 9, &bezt.vec[0][0]);
        bezt.tilt = floats[9];
        bezt.weight = floats[10];
        bezt.radius = floats[11];
        ints += BEZT_INTS;
        floats += BEZT_FLOATS;
      }
    }
    else {
      nu->bp = MEM_new_array_zeroed<BPoint>(nu->pntsu * nu->pntsv, __func__);
      for (BPoint &bp : MutableSpan(nu->bp, nu->pntsu * nu->pntsv)) {
        bp.f1 = uint8_t(ints[0]);
        bp.hide = short(ints[1]);
        std::copy_n(floats, 4, bp.vec);
        bp.tilt = floats[4];
        bp.weight = floats[5];
        bp.radius = floats[6];
        ints += BP_INTS;
        floats += BP_FLOATS;
      }
      if (nu->type == CU_NURBS) {
        BKE_nurb_knot_calc_u(nu);
        BKE_nurb_knot_calc_v(nu);
      }
    }
    BLI_addtail(&nurbs, nu);
  }
  Curve &cu = curve_of(ob);
  cu.actnu = actnu;
  cu.actvert = actvert;
  data_changed(ob);
}

/* Text: its body (UTF-8; the edit text in Edit Mode), each character's format, the cursor and selection, the text
 * boxes, and in Edit Mode where the evaluated layout put the cursor and the selection boxes. */
struct TextHeader {
  const char *body;
  int len_char32;
  const CharInfo *info;
  int pos, selstart, selend;
  const float *textcurs;
  const EditFontSelBox *selboxes;
  int selboxes_len;
  const TextBox *tb;
  int totbox, actbox;
};

EXPORT(curve_text_get) const TextHeader *curve_text_get(Object *ob)
{
  static TextHeader header;
  Curve &cu = curve_of(ob);
  if (const EditFont *ef = cu.editfont) {
    static std::string body;
    body.resize(BLI_str_utf32_as_utf8_len(ef->textbuf) + 1);
    BLI_str_utf32_as_utf8(body.data(), ef->textbuf, body.size());
    header = {body.c_str(), ef->len, ef->textbufinfo, ef->pos, ef->selstart, ef->selend, &ef->textcurs[0][0], ef->selboxes,
              ef->selboxes_len, cu.tb, cu.totbox, cu.actbox};
  }
  else {
    header = {cu.str, cu.len_char32, cu.strinfo, cu.pos, cu.selstart, cu.selend, nullptr, nullptr, 0, cu.tb, cu.totbox, cu.actbox};
  }
  return &header;
}

/* Sets the text (UTF-8) and its characters' formats (one per character, or null for none), as reading a file sets
 * them; in Edit Mode the edit text is made from them again. */
EXPORT(curve_text_set) void curve_text_set(Object *ob, const char *body, const CharInfo *info, int pos, int selstart, int selend)
{
  Curve &cu = curve_of(ob);
  MEM_SAFE_DELETE(cu.str);
  MEM_SAFE_DELETE(cu.strinfo);
  size_t len_bytes;
  cu.len_char32 = int(BLI_strlen_utf8_ex(body, &len_bytes));
  cu.len = int(len_bytes);
  cu.str = MEM_new_array_uninitialized<char>(len_bytes + sizeof(char32_t), "str");
  memcpy(cu.str, body, len_bytes + 1);
  cu.strinfo = MEM_new_array<CharInfo>(cu.len_char32 + 4, "strinfo");
  if (info) {
    std::copy_n(info, cu.len_char32, cu.strinfo);
  }
  cu.pos = pos;
  cu.selstart = selstart;
  cu.selend = selend;
  if (cu.editfont) {
    ED_curve_editfont_make(ob);
    cu.editfont->selstart = selstart;
    cu.editfont->selend = selend;
  }
  data_changed(ob);
}

/* What RNA's bevel_mode setter and update do (rna_Curve_bevel_mode_set, rna_Curve_bevel_resolution_update): the
 * Profile mode's profile made when there is none, and fitted to the bevel resolution. */
EXPORT(curve_bevel_profile_update) void curve_bevel_profile_update(Object *ob)
{
  Curve &cu = curve_of(ob);
  if (cu.bevel_mode != CU_BEV_MODE_CURVE_PROFILE) {
    return;
  }
  if (cu.bevel_profile == nullptr) {
    cu.bevel_profile = BKE_curveprofile_add(PROF_PRESET_LINE);
  }
  BKE_curveprofile_init(cu.bevel_profile, cu.bevresol + 1);
  data_changed(ob);
}

/* Sets the text boxes (x, y, width and height each) and the active one. */
EXPORT(curve_text_boxes_set) void curve_text_boxes_set(Object *ob, const float *boxes, int totbox, int actbox)
{
  Curve &cu = curve_of(ob);
  cu.totbox = std::clamp(totbox, 1, MAXTEXTBOX);
  cu.actbox = actbox;
  std::copy_n(boxes, 4 * cu.totbox, &cu.tb[0].x);
  data_changed(ob);
}

/* Blender's built-in font, in G_MAIN as BKE_vfont_builtin_ensure keeps it. */
EXPORT(curve_vfont_builtin) VFont *curve_vfont_builtin() { return BKE_vfont_builtin_ensure(); }

/* Sets the regular, bold, italic or bold italic font (0 to 3), as RNA's font setters do. */
EXPORT(curve_text_font_set) void curve_text_font_set(Object *ob, int slot, VFont *vfont)
{
  Curve &cu = curve_of(ob);
  VFont **fonts[] = {&cu.vfont, &cu.vfontb, &cu.vfonti, &cu.vfontbi};
  if (*fonts[slot]) {
    id_us_min(&(*fonts[slot])->id);
  }
  *fonts[slot] = vfont;
  id_us_plus(&vfont->id);
  data_changed(ob);
  DEG_relations_tag_update(G_MAIN);
}

/* The object a Curve's pointer (bevel_object, taper_object, follow_curve) names, at its DNA offset. */
EXPORT(curve_object_pointer_set) void curve_object_pointer_set(Object *ob, int offset, Object *target)
{
  *reinterpret_cast<Object **>(reinterpret_cast<char *>(ob->data) + offset) = target;
  data_changed(ob);
  DEG_relations_tag_update(G_MAIN);
}

struct CurveNormals {
  int floats_num;
  const float *floats;
};

/* blender-port: draw_cache_impl_curve.cc curve_create_edit_curves_nor, as floats: per evaluated point its position,
 * radius, normal and tangent, for a 3D curve. */
EXPORT(curve_edit_normals) const CurveNormals *curve_edit_normals(bContext *C, Object *ob)
{
  static CurveNormals header;
  static Vector<float> floats;
  floats.clear();
  const Object *evaluated = DEG_get_evaluated(CTX_data_depsgraph_pointer(C), ob);
  const CurveCache *cache = evaluated->runtime->curve_cache;
  if (cache && curve_of(ob).flag & CU_3D) {
    const Nurb *nu = static_cast<const Nurb *>(nurbs_of(ob).first);
    for (const BevList *bl = static_cast<const BevList *>(cache->bev.first); nu && bl; bl = bl->next, nu = nu->next) {
      for (int i = 0; i < bl->nr; i += nu->resolu / 16 + 1) {
        const BevPoint &point = bl->bevpoints[i];
        float normal[3] = {1.0f, 0.0f, 0.0f};
        mul_qt_v3(point.quat, normal);
        floats.extend(Span(point.vec, 3));
        floats.append(point.radius);
        floats.extend(Span(normal, 3));
        floats.extend(Span(point.dir, 3));
      }
    }
  }
  header = {int(floats.size()), floats.data()};
  return &header;
}

/* What curve evaluation reaches of Blender beyond the module. */

namespace blender {

/* As screen_ops.cc answers it with no screen playing: the module's window plays no animation (Bylonder's timeline
 * does, outside it). */
bScreen *ED_screen_animation_playing(const wmWindowManager * /*wm*/) { return nullptr; }

}  // namespace blender
