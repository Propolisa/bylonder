/* What the window's editors show, kept as Main's data is read again (undo-api.cc). */
#pragma once

#include "BLI_map.hh"
#include "BLI_sys_types.h"

namespace blender {
struct bContext;
struct ID;
struct Main;
}  // namespace blender

/* Blender keeps its own screens' data through an undo step's read by session uid (readfile.cc
 * read_undo_remap_noundo_data) and clears it for another file's; the window's screen and workspace are outside Main, so
 * neither reaches them. Made of Main before the read, its restore() gives them the data of the same uid after it, or none. */
class EditorLinks {
  struct Source {
    uint uid;
    /* A node tree or master collection within the data of that uid. */
    bool embedded;
  };
  blender::Map<const blender::ID *, Source> sources_;

 public:
  explicit EditorLinks(blender::Main *bmain);
  void restore(blender::bContext *C) const;
};
