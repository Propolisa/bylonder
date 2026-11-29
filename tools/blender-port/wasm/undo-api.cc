/* Blender's undo on Main's context (ed_undo.cc, undo_system.cc, memfile_undo.cc, editmesh_undo.cc): the window
 * manager's undo stack, whose steps Blender's undo types write and load. Bylonder's editor keeps one history; each of
 * its steps holds the Blender step pushed with it, which loading makes Main's state again. */
#include "BKE_context.hh"
#include "BKE_main.hh"
#include "BKE_undo_system.hh"
#include "BKE_wm_runtime.hh"
#include "BLI_listbase.h"
#include "BLI_listbase_iterator.hh"
#include "BLO_undofile.hh"
#include "DNA_windowmanager_types.h"
#include "ED_undo.hh"
#include "WM_api.hh"

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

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

/* Auto Save as wm_autosave_write writes it with global undo: the last memfile step's chunks as one file
 * (BLO_memfile_write_file) at `filepath` in the module's file system, which costs a copy, not Main written again.
 * False without an active memfile step (an object in Edit Mode), where the caller writes Main itself. */
EXPORT(undo_memfile_write) bool undo_memfile_write(bContext *C, const char *filepath)
{
  MemFile *memfile = ED_undosys_stack_memfile_get_if_active(stack_of(C));
  return memfile && BLO_memfile_write_file(memfile, filepath);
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

/* Makes Main's state a step's, undoing or redoing to it; false when the stack no longer holds it. */
EXPORT(undo_load) bool undo_load(bContext *C, UndoStep *step)
{
  UndoStack *ustack = stack_of(C);
  if (BLI_findindex(&ustack->steps, step) == -1) {
    return false;
  }
  if (step != ustack->step_active) {
    /* Main as the editor left it after the last step, which may have changed since (between pushes), pushed first: the
     * step loaded then keeps only the data-blocks unchanged from it (memfile steps reuse them). A push after an undo
     * would drop the steps ahead. */
    if (ustack->step_active == ustack->steps.last && ustack->step_active->type == BKE_UNDOSYS_TYPE_MEMFILE) {
      undo_push(C, "Edit");
    }
    /* As ed_undo_step_pre: jobs reading the data an undo frees (an asset list's of Main) end first. */
    WM_jobs_kill_all(CTX_wm_manager(C));
    BKE_undosys_step_load_data(ustack, C, step);
  }
  return true;
}

/* The active step, which the last push or load made. */
EXPORT(undo_active) UndoStep *undo_active(bContext *C) { return stack_of(C)->step_active; }
