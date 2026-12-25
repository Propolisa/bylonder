/* Context.temp_override for the page's scripts (src/python/bpy_rna.js), as bpy_rna_context.cc gives CPython's: the
 * members a script sets are found by Blender's context lookup (ctx_data_get) where it looks up CPython's. */
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "BKE_context.hh"
#include "BLI_vector.hh"
#include "RNA_access.hh"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
#define WRAP_(prefix, name) prefix##name
#define WRAP(prefix, name) WRAP_(prefix, name)

using namespace blender;

struct Member {
  bool collection = false;
  Vector<PointerRNA> items;
};
struct Override {
  std::map<std::string, Member> members;
  bContext_PyState state;
  wmWindow *window;
  bScreen *screen;
  ScrArea *area;
  ARegion *region;
};
static std::vector<std::unique_ptr<Override>> overrides;
static Override *found(const void *context)
{
  for (const std::unique_ptr<Override> &item : overrides) {
    if (item.get() == context) {
      return item.get();
    }
  }
  return nullptr;
}

/* An override entered: the members of the one it is in, then those bpy_context_override_add gives it. */
EXPORT(bpy_context_override_push) void bpy_context_override_push(bContext *C)
{
  auto item = std::make_unique<Override>();
  if (const Override *outer = found(CTX_py_dict_get(C))) {
    item->members = outer->members;
  }
  item->window = CTX_wm_window(C);
  item->screen = CTX_wm_screen(C);
  item->area = CTX_wm_area(C);
  item->region = CTX_wm_region(C);
  CTX_py_state_push(C, &item->state, item.get());
  overrides.push_back(std::move(item));
}
/* A member's struct (none: None), or one more of a collection's; the window's own members set the context's. */
EXPORT(bpy_context_override_add)
void bpy_context_override_add(bContext *C, const char *name, StructRNA *type, ID *id, void *data, const bool collection)
{
  const StringRef member = name;
  if (member == "window") {
    CTX_wm_window_set(C, static_cast<wmWindow *>(data));
  }
  else if (member == "screen") {
    CTX_wm_screen_set(C, static_cast<bScreen *>(data));
  }
  else if (member == "area") {
    CTX_wm_area_set(C, static_cast<ScrArea *>(data));
  }
  else if (member == "region") {
    CTX_wm_region_set(C, static_cast<ARegion *>(data));
  }
  else {
    Member &entry = overrides.back()->members[name];
    if (!collection || !entry.collection) {
      entry = {collection, {}};
    }
    if (data) {
      entry.items.append(RNA_pointer_create_discrete(id, type, data));
    }
  }
}
EXPORT(bpy_context_override_pop) void bpy_context_override_pop(bContext *C)
{
  const std::unique_ptr<Override> item = std::move(overrides.back());
  overrides.pop_back();
  CTX_py_state_pop(C, &item->state);
  /* Setting a window or area takes its members out of the override this one was in: only where it changed. */
  if (item->window != CTX_wm_window(C) || item->screen != CTX_wm_screen(C) || item->area != CTX_wm_area(C) || item->region != CTX_wm_region(C)) {
    CTX_wm_window_set(C, item->window);
    CTX_wm_screen_set(C, item->screen);
    CTX_wm_area_set(C, item->area);
    CTX_wm_region_set(C, item->region);
  }
}

#define BPY_CONTEXT_MEMBER_GET _ZN7blender22BPY_context_member_getEPNS_8bContextEPKcPNS_18bContextDataResultE
#define BPY_CONTEXT_CLEAR_MEMBERS _ZN7blender36BPY_context_dict_clear_members_arrayEPPvS0_PPKcj
/* port-override: a member the page's scripts override comes from them, any other override's from CPython. */
extern "C" bool WRAP(__real_, BPY_CONTEXT_MEMBER_GET)(bContext *C, const char *member, bContextDataResult *result);
extern "C" bool WRAP(__wrap_, BPY_CONTEXT_MEMBER_GET)(bContext *C, const char *member, bContextDataResult *result)
{
  const Override *item = found(CTX_py_dict_get(C));
  if (!item) {
    return WRAP(__real_, BPY_CONTEXT_MEMBER_GET)(C, member, result);
  }
  const auto entry = item->members.find(member);
  if (entry == item->members.end()) {
    return false;
  }
  if (entry->second.collection) {
    for (const PointerRNA &ptr : entry->second.items) {
      CTX_data_list_add_ptr(result, &ptr);
    }
    CTX_data_type_set(result, ContextDataType::Collection);
  }
  else if (!entry->second.items.is_empty()) {
    CTX_data_pointer_set_ptr(result, &entry->second.items[0]);
    CTX_data_type_set(result, ContextDataType::Pointer);
  }
  return true;
}
/* port-override: the same for the members a new window, area or scene takes out of an override. */
extern "C" void WRAP(__real_, BPY_CONTEXT_CLEAR_MEMBERS)(void **dict_p, void *dict_orig, const char *members[], uint length);
extern "C" void WRAP(__wrap_, BPY_CONTEXT_CLEAR_MEMBERS)(void **dict_p, void *dict_orig, const char *members[], const uint length)
{
  Override *item = found(*dict_p);
  if (!item) {
    WRAP(__real_, BPY_CONTEXT_CLEAR_MEMBERS)(dict_p, dict_orig, members, length);
    return;
  }
  for (const char *member : Span(members, length)) {
    item->members.erase(member);
  }
}
