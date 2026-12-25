/* bpy.data.libraries.load for the page's scripts (src/python/bpy_rna.js), as bpy_library_load.cc gives it to CPython's:
 * what a .blend file holds by ID collection, and some of it linked or appended.
 * blender-port: source/blender/python/intern/bpy_library_load.cc bpy_lib_enter and bpy_lib_exit. */
#include <string>

#include "BKE_blendfile_link_append.hh"
#include "BKE_context.hh"
#include "BKE_idtype.hh"
#include "BKE_lib_id.hh"
#include "BKE_main.hh"
#include "BKE_report.hh"
#include "BLI_linklist.h"
#include "BLI_serialize.hh"
#include "BLI_string_ref.hh"
#include "BLI_vector.hh"
#include "BLO_readfile.hh"
#include "DNA_space_enums.h"
#include "MEM_guardedalloc.h"

#include <sstream>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

using namespace blender;

/* The names of a file's data-blocks by collection (node_groups) as JSON, or null when it cannot be read. */
EXPORT(bpy_library_names) const char *bpy_library_names(const char *filepath, const bool assets_only)
{
  static std::string json;
  BlendFileReadReport report = {};
  BlendHandle *handle = BLO_blendhandle_from_file(filepath, &report);
  if (!handle) {
    return nullptr;
  }
  io::serialize::DictionaryValue names;
  int step = 0;
  while (const short code = BKE_idtype_idcode_iter_step(&step)) {
    if (!BKE_idtype_idcode_is_linkable(code)) {
      continue;
    }
    const auto list = names.append_array(BKE_idtype_idcode_to_name_plural(code));
    int count = 0;
    LinkNode *found = BLO_blendhandle_get_datablock_names(handle, code, assets_only, &count);
    for (const LinkNode *node = found; node; node = node->next) {
      list->append_str(static_cast<const char *>(node->link));
    }
    BLI_linklist_freeN(found);
  }
  BLO_blendhandle_close(handle);
  std::ostringstream stream;
  io::serialize::JsonFormatter().serialize(stream, names);
  json = stream.str();
  return json.c_str();
}

enum { LOAD_LINK = 1, LOAD_PACK = 2, LOAD_RELATIVE = 4, LOAD_FAKE_USER = 8, LOAD_RECURSIVE = 16, LOAD_REUSE = 32, LOAD_CLEAR_ASSET = 64 };

/* Loads data-blocks, one "collection\tname" a line; their IDs, in the order asked, null for one the file has not. */
EXPORT(bpy_library_load) ID **bpy_library_load(bContext *C, const char *filepath, const char *wanted, const int options)
{
  static Vector<ID *> loaded;
  loaded.clear();
  Main *bmain = CTX_data_main(C);
  const auto flag = [&](const int option, const int value) { return options & option ? value : 0; };
  LibraryLink_Params params;
  BKE_main_id_tag_all(bmain, ID_TAG_PRE_EXISTING, true);
  BLO_library_link_params_init(&params, bmain,
                               flag(LOAD_LINK, FILE_LINK) | flag(LOAD_PACK, BLO_LIBLINK_PACK) | flag(LOAD_RELATIVE, FILE_RELPATH) |
                                   flag(LOAD_FAKE_USER, BLO_LIBLINK_APPEND_SET_FAKEUSER) | flag(LOAD_RECURSIVE, BLO_LIBLINK_APPEND_RECURSIVE) |
                                   flag(LOAD_REUSE, BLO_LIBLINK_APPEND_LOCAL_ID_REUSE) | flag(LOAD_CLEAR_ASSET, BLO_LIBLINK_APPEND_ASSET_DATA_CLEAR),
                               0);
  BlendfileLinkAppendContext *context = BKE_blendfile_link_append_context_new(&params);
  BKE_blendfile_link_append_context_library_add(context, filepath, nullptr);
  Vector<BlendfileLinkAppendContextItem *> items;
  std::istringstream lines(wanted);
  for (std::string line; std::getline(lines, line);) {
    const size_t tab = line.find('\t');
    const std::string collection = line.substr(0, tab), name = line.substr(tab + 1);
    int step = 0;
    BlendfileLinkAppendContextItem *item = nullptr;
    while (const short code = BKE_idtype_idcode_iter_step(&step)) {
      if (BKE_idtype_idcode_is_linkable(code) && collection == BKE_idtype_idcode_to_name_plural(code)) {
        item = BKE_blendfile_link_append_context_item_add(context, name.c_str(), code, nullptr);
        BKE_blendfile_link_append_context_item_library_index_enable(context, item, 0);
      }
    }
    items.append(item);
  }
  BKE_blendfile_link_append_context_init_done(context);
  BKE_blendfile_link(context, nullptr);
  if (options & LOAD_PACK) {
    BKE_blendfile_link_pack(context, nullptr);
  }
  else if (!(options & LOAD_LINK)) {
    BKE_blendfile_append(context, nullptr);
  }
  BKE_blendfile_link_append_context_finalize(context);
  for (BlendfileLinkAppendContextItem *item : items) {
    loaded.append(item ? BKE_blendfile_link_append_context_item_newid_get(context, item) : nullptr);
  }
  BKE_blendfile_link_append_context_free(context);
  BKE_main_id_tag_all(bmain, ID_TAG_PRE_EXISTING, false);
  return loaded.data();
}
