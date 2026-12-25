/* Blender's undo on Main's context (ed_undo.cc, undo_system.cc, memfile_undo.cc, editmesh_undo.cc): the window
 * manager's undo stack, whose steps Blender's undo types write and load. Bylonder's editor keeps one history; each of
 * its steps holds the Blender step pushed with it, which loading makes Main's state again. */
#include "BKE_context.hh"
#include "BKE_lib_id.hh"
#include "BKE_lib_query.hh"
#include "BKE_main.hh"
#include "BKE_main_idmap.hh"
#include "BKE_node.hh"
#include "BKE_undo_system.hh"
#include "BKE_wm_runtime.hh"
#include "BLI_listbase.h"
#include "BLI_listbase_iterator.hh"
#include "BLO_undofile.hh"
#include "DNA_collection_types.h"
#include "DNA_node_types.h"
#include "DNA_scene_types.h"
#include "DNA_screen_types.h"
#include "DNA_windowmanager_types.h"
#include "DNA_workspace_types.h"
#include "ED_undo.hh"
#include "WM_api.hh"
#include "WM_types.hh"
#include "wm_event_system.hh"

#include "editor-links.hh"

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

/* port-override: ED_undo_operator_repeat_cb_evt, a redo panel's button changed the last operator, which Blender undoes and runs again
 * (ED_undo_operator_repeat): the page, whose history has the undo steps, does both once the button's functions have
 * returned (wm_operator_repeat). */
extern "C" __attribute__((import_module("env"), import_name("page_operator_repeat"))) void page_operator_repeat();
extern "C" void __wrap__ZN7blender30ED_undo_operator_repeat_cb_evtEPNS_8bContextEPvi(bContext * /*C*/, void * /*op*/, int /*retval*/) { page_operator_repeat(); }

namespace blender {
void window_jobs_end(bContext *C);
}
static UndoStack *stack_of(bContext *C) { return CTX_wm_manager(C)->runtime->undo_stack; }

/* A new undo stack from Main as it is, as reading a file starts one (wm_file_read_post). */
EXPORT(undo_stack_init) void undo_stack_init(bContext *C)
{
  static const bool types = (ED_undosys_type_init(), true);
  (void)types;
  wmWindowManager *wm = CTX_wm_manager(C);
  if (wm->runtime->undo_stack == nullptr) {
    wm->runtime->undo_stack = BKE_undosys_stack_create();
  }
  else {
    BKE_undosys_stack_clear(wm->runtime->undo_stack);
  }
  BKE_undosys_stack_init_from_main(wm->runtime->undo_stack, CTX_data_main(C));
  BKE_undosys_stack_init_from_context(wm->runtime->undo_stack, C);
}

/* As memfile_undo.cc declares it. */
struct MemFileUndoStep {
  UndoStep step;
  MemFileUndoData *data;
};

/* Whether a memfile step wrote a chunk the step before it did not (BLO_memfile_chunk_add). */
static bool memfile_changed(UndoStep *step)
{
  const MemFile &memfile = reinterpret_cast<MemFileUndoStep *>(step)->data->memfile;
  for (const MemFileChunk &chunk : memfile.chunks) {
    if (!chunk.is_identical) {
      return true;
    }
  }
  return false;
}

/* Pushes a step of Main's state (a memfile step, or an edit-mode step while an object is edited) and returns the
 * active step: the last one when Main did not change, as a memfile step that wrote no new chunk holds nothing. */
EXPORT(undo_push) UndoStep *undo_push(bContext *C, const char *name)
{
  UndoStack *ustack = stack_of(C);
  UndoStep *last = ustack->step_active;
  ED_undo_push(C, name);
  UndoStep *step = ustack->step_active;
  if (last && step != last && step->type == BKE_UNDOSYS_TYPE_MEMFILE && !memfile_changed(step)) {
    BKE_undosys_stack_clear_active(ustack);
  }
  return ustack->step_active;
}

static ID *embedded_id(ID *id)
{
  if (GS(id->name) == ID_SCE) {
    return &id_cast<Scene *>(id)->master_collection->id;
  }
  bNodeTree *tree = bke::node_tree_from_id(id);
  return tree ? &tree->id : nullptr;
}

EditorLinks::EditorLinks(Main *bmain)
{
  ID *id;
  FOREACH_MAIN_ID_BEGIN (bmain, id) {
    sources_.add(id, {id->session_uid, false});
    if (const ID *embedded = embedded_id(id)) {
      sources_.add(embedded, {id->session_uid, true});
    }
  }
  FOREACH_MAIN_ID_END;
}

void EditorLinks::restore(bContext *C) const
{
  Main *bmain = CTX_data_main(C);
  IDNameLib_Map *ids = BKE_main_idmap_create(bmain, false, nullptr, MAIN_IDMAP_TYPE_UID);
  const auto link = [&](LibraryIDLinkCallbackData *data) {
    if (const Source *source = sources_.lookup_ptr(*data->id_pointer)) {
      ID *id = BKE_main_idmap_lookup_uid(ids, source->uid);
      *data->id_pointer = id && source->embedded ? embedded_id(id) : id;
      if (id && !source->embedded && (data->cb_flag & IDWALK_CB_USER_ONE)) {
        id_us_ensure_real(id);
      }
    }
    return int(IDWALK_RET_NOP);
  };
  wmWindow *win = CTX_wm_window(C);
  for (ID *owner : {&WM_window_get_active_screen(win)->id, &WM_window_get_active_workspace(win)->id}) {
    BKE_library_foreach_ID_link(bmain, owner, link, nullptr, IDWALK_INCLUDE_UI | IDWALK_NO_ORIG_POINTERS_ACCESS);
  }
  BKE_main_idmap_destroy(ids);
}

/* Ends the operators that wait for a job (tracking), whose edits are in no step yet; false when none does. One that
 * finished after an undo would push a step then, dropping those to redo. */
static bool job_operators_end(bContext *C)
{
  bool any = false;
  ListBaseT<wmEventHandler> &handlers = CTX_wm_window(C)->runtime->modalhandlers;
  for (wmEventHandler &handler : handlers.items_mutable()) {
    if (handler.type != WM_HANDLER_TYPE_OP || reinterpret_cast<wmEventHandler_Op &>(handler).is_fileselect) {
      continue;
    }
    wmOperator *op = reinterpret_cast<wmEventHandler_Op &>(handler).op;
    WM_event_remove_modal_handler(&handlers, op, false);
    if (op->type->cancel) {
      op->type->cancel(C, op);
    }
    WM_operator_free(op);
    any = true;
  }
  return any;
}

/* Makes Main's state a step's, undoing or redoing to it; false when the stack no longer holds it. */
EXPORT(undo_load) bool undo_load(bContext *C, UndoStep *step)
{
  UndoStack *ustack = stack_of(C);
  if (BLI_findindex(&ustack->steps, step) == -1) {
    return false;
  }
  if (step == ustack->step_active) {
    return true;
  }
  /* As ed_undo_step_pre: jobs reading the data an undo frees (an asset list's of Main) end first. */
  const bool edited = WM_jobs_has_running(CTX_wm_manager(C)) && job_operators_end(C);
  window_jobs_end(C);
  /* Main as the editor left it after the last step, which may have changed since (between pushes), pushed first: the
   * step loaded then keeps only the data-blocks unchanged from it (memfile steps reuse them). A push after an undo
   * drops the steps ahead, as an edit does. */
  if ((edited || ustack->step_active == ustack->steps.last) && ustack->step_active->type == BKE_UNDOSYS_TYPE_MEMFILE) {
    undo_push(C, "Edit");
    if (BLI_findindex(&ustack->steps, step) == -1) {
      return false;
    }
  }
  const EditorLinks links(CTX_data_main(C));
  BKE_undosys_step_load_data(ustack, C, step);
  links.restore(C);
  return true;
}

/* The active step, which the last push or load made. */
EXPORT(undo_active) UndoStep *undo_active(bContext *C) { return stack_of(C)->step_active; }
