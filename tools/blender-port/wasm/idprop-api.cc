/* Custom properties as Blender's Python sets them (python/generic/idprop_py_api.cc and idprop_py_ui_api.cc), for JS
 * (src/python/bpy_rna.js): a struct's property from a value, in BKE's JSON for ID properties, and its UI data (limits,
 * default, description) read and written as JSON. */
#include <algorithm>
#include <limits>
#include <sstream>
#include <utility>

#include "BKE_idprop.hh"
#include "BKE_idtype.hh"
#include "BLI_serialize.hh"
#include "BLI_string.h"
#include "DNA_ID.h"
#include "MEM_guardedalloc.h"
#include "RNA_access.hh"
#include "RNA_enum_types.hh"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

using namespace blender;
using namespace blender::io::serialize;

static IDProperty *properties_of(StructRNA *type, ID *id, void *data, const bool create)
{
  PointerRNA ptr = RNA_pointer_create_discrete(id, type, data);
  return RNA_struct_idprops_check(type) ? RNA_struct_idprops(&ptr, create) : nullptr;
}
static std::unique_ptr<Value> parsed(const char *json)
{
  std::istringstream stream(json);
  return JsonFormatter().deserialize(stream);
}

/* struct[name] = value: `json` as BKE's idprop_serialize.cc writes a list of one property, or the data-block `value`. */
EXPORT(bpy_idprop_set) bool bpy_idprop_set(StructRNA *type, ID *id, void *data, const char *name, const char *json, ID *value)
{
  IDProperty *group = properties_of(type, id, data, true), *made = nullptr;
  if (value) {
    IDPropertyTemplate initial = {};
    initial.id = value;
    made = IDP_New(IDP_ID, &initial, name);
  }
  else if (const std::unique_ptr<Value> read = parsed(json)) {
    made = bke::idprop::convert_from_serialize_value(*read);
  }
  if (!group || !made) {
    return false;
  }
  STRNCPY(made->name, name);
  IDProperty *existing = IDP_GetPropertyFromGroup(group, name);
  if (existing) {
    /* Its limits and description stay, converted to the new type (BPy_IDProperty_Map_ValidateAndCreate). */
    if (IDPropertyUIData *ui_data = std::exchange(existing->ui_data, nullptr)) {
      made->ui_data = IDP_TryConvertUIData(ui_data, IDP_ui_data_type(existing), IDP_ui_data_type(made));
    }
    made->flag |= existing->flag & IDP_FLAG_OVERRIDABLE_LIBRARY;
  }
  IDP_ReplaceInGroup_ex(group, made, existing, 0);
  return true;
}
/* del struct[name] */
EXPORT(bpy_idprop_remove) bool bpy_idprop_remove(StructRNA *type, ID *id, void *data, const char *name)
{
  IDProperty *group = properties_of(type, id, data, false);
  IDProperty *prop = group ? IDP_GetPropertyFromGroup(group, name) : nullptr;
  if (prop) {
    IDP_FreeFromGroup(group, prop);
  }
  return prop != nullptr;
}

/* Whether a property (an identifier, or a custom property's `["name"]`) is overridable in a library override
 * (is_property_overridable_library), and set so (property_overridable_library_set). */
EXPORT(bpy_property_overridable) bool bpy_property_overridable(StructRNA *type, ID *id, void *data, const char *name)
{
  PointerRNA ptr = RNA_pointer_create_discrete(id, type, data);
  PropertyRNA *prop = RNA_struct_find_property(&ptr, name);
  return prop && RNA_property_overridable_get(&ptr, prop);
}
EXPORT(bpy_property_overridable_set) bool bpy_property_overridable_set(StructRNA *type, ID *id, void *data, const char *name, const bool value)
{
  PointerRNA ptr = RNA_pointer_create_discrete(id, type, data);
  PropertyRNA *prop = RNA_struct_find_property(&ptr, name);
  return prop && RNA_property_overridable_library_set(&ptr, prop, value);
}

/* An ID property's UI data, or null when its type has none. */
static IDProperty *with_ui_data(StructRNA *type, ID *id, void *data, const char *name)
{
  IDProperty *group = properties_of(type, id, data, false);
  IDProperty *prop = group ? IDP_GetPropertyFromGroup(group, name) : nullptr;
  if (!prop || !IDP_ui_data_supported(prop)) {
    return nullptr;
  }
  IDP_ui_data_ensure(prop);
  return prop;
}
static const char *subtype_identifier(const int subtype)
{
  const char *identifier = nullptr;
  RNA_enum_identifier(rna_enum_property_subtype_items, subtype, &identifier);
  return identifier ? identifier : "NONE";
}
template<typename T, typename D> static void append_default(DictionaryValue &dict, const T *values, const int length, const D value)
{
  if (!values) {
    if constexpr (std::is_same_v<D, double>) {
      dict.append_double("default", value);
    }
    else {
      dict.append_int("default", value);
    }
    return;
  }
  auto list = dict.append_array("default");
  for (int i = 0; i < length; i++) {
    if constexpr (std::is_same_v<D, double>) {
      list->append_double(values[i]);
    }
    else {
      list->append_int(values[i]);
    }
  }
}
template<typename UI> static void append_limits(DictionaryValue &dict, const UI &ui)
{
  const auto append = [&](const char *key, const auto value) {
    if constexpr (std::is_same_v<UI, IDPropertyUIDataFloat>) {
      dict.append_double(key, value);
    }
    else {
      dict.append_int(key, value);
    }
  };
  append("min", ui.min);
  append("max", ui.max);
  append("soft_min", ui.soft_min);
  append("soft_max", ui.soft_max);
  append("step", ui.step);
}

/* IDPropertyUIManager.as_dict(), as JSON; null without UI data. */
EXPORT(bpy_idprop_ui_get) const char *bpy_idprop_ui_get(StructRNA *type, ID *id, void *data, const char *name)
{
  const IDProperty *prop = with_ui_data(type, id, data, name);
  if (!prop) {
    return nullptr;
  }
  static std::string json;
  DictionaryValue dict;
  dict.append_str("subtype", subtype_identifier(prop->ui_data->rna_subtype));
  if (prop->ui_data->description) {
    dict.append_str("description", prop->ui_data->description);
  }
  switch (IDP_ui_data_type(prop)) {
    case IDP_UI_DATA_TYPE_INT: {
      const auto &ui = *reinterpret_cast<const IDPropertyUIDataInt *>(prop->ui_data);
      append_limits(dict, ui);
      append_default(dict, ui.default_array, ui.default_array_len, int64_t(ui.default_value));
      if (ui.enum_items_num) {
        auto items = dict.append_array("items");
        for (const IDPropertyUIDataEnumItem &item : Span(ui.enum_items, ui.enum_items_num)) {
          auto entry = items->append_array();
          entry->append_str(item.identifier);
          entry->append_str(item.name);
          entry->append_str(item.description ? item.description : "");
          entry->append_int(item.icon);
          entry->append_int(item.value);
        }
      }
      break;
    }
    case IDP_UI_DATA_TYPE_FLOAT: {
      const auto &ui = *reinterpret_cast<const IDPropertyUIDataFloat *>(prop->ui_data);
      append_limits(dict, ui);
      dict.append_int("precision", ui.precision);
      append_default(dict, ui.default_array, ui.default_array_len, ui.default_value);
      break;
    }
    case IDP_UI_DATA_TYPE_BOOLEAN: {
      const auto &ui = *reinterpret_cast<const IDPropertyUIDataBool *>(prop->ui_data);
      append_default(dict, ui.default_array, ui.default_array_len, int64_t(ui.default_value));
      break;
    }
    case IDP_UI_DATA_TYPE_STRING: {
      const char *value = reinterpret_cast<const IDPropertyUIDataString *>(prop->ui_data)->default_value;
      dict.append_str("default", value ? value : "");
      break;
    }
    case IDP_UI_DATA_TYPE_ID: {
      const char *identifier = "OBJECT";
      RNA_enum_identifier(rna_enum_id_type_items, reinterpret_cast<const IDPropertyUIDataID *>(prop->ui_data)->id_type, &identifier);
      dict.append_str("id_type", identifier);
      break;
    }
    default:
      break;
  }
  std::ostringstream stream;
  JsonFormatter().serialize(stream, dict);
  json = stream.str();
  return json.c_str();
}

static std::optional<double> number(const DictionaryValue &dict, const char *key)
{
  const std::shared_ptr<Value> *value = dict.lookup(key);
  if (!value) {
    return std::nullopt;
  }
  const BooleanValue *flag = (*value)->as_boolean_value();
  const IntValue *integer = (*value)->as_int_value();
  const DoubleValue *real = (*value)->as_double_value();
  return flag ? std::optional(double(flag->value())) : integer ? std::optional(double(integer->value())) : real ? std::optional(real->value()) : std::nullopt;
}
static char *string(const DictionaryValue &dict, const char *key)
{
  const std::optional<StringRefNull> value = dict.lookup_str(key);
  return value ? BLI_strdup(value->c_str()) : nullptr;
}
template<typename T, typename D> static void read_default(const DictionaryValue &dict, T *&values, int &length, D &single)
{
  if (const std::optional<double> value = number(dict, "default")) {
    MEM_SAFE_DELETE(values);
    length = 0;
    single = D(*value);
  }
  else if (const ArrayValue *list = dict.lookup_array("default")) {
    MEM_SAFE_DELETE(values);
    length = int(list->elements().size());
    values = MEM_new_array_zeroed<T>(length, __func__);
    for (const int i : list->elements().index_range()) {
      const Value &item = *list->elements()[i];
      values[i] = item.as_double_value() ? T(item.as_double_value()->value()) : item.as_int_value() ? T(item.as_int_value()->value()) : T(0);
    }
  }
}
/* The limits as Blender's update() sets them, each kept within the others.
 * blender-port: source/blender/python/generic/idprop_py_ui_api.cc idprop_ui_data_update_float */
template<typename UI> static void read_limits(const DictionaryValue &dict, UI &ui)
{
  using T = decltype(ui.min);
  const auto as = [](const double value) {
    return T(std::clamp(value, double(std::numeric_limits<T>::lowest()), double(std::numeric_limits<T>::max())));
  };
  if (const auto min = number(dict, "min")) {
    ui.min = as(*min);
    ui.soft_min = std::max(ui.soft_min, ui.min);
    ui.max = std::max(ui.min, ui.max);
  }
  if (const auto max = number(dict, "max")) {
    ui.max = as(*max);
    ui.soft_max = std::min(ui.soft_max, ui.max);
    ui.min = std::min(ui.min, ui.max);
  }
  if (const auto soft_min = number(dict, "soft_min")) {
    ui.soft_min = std::max(as(*soft_min), ui.min);
    ui.soft_max = std::max(ui.soft_min, ui.soft_max);
  }
  if (const auto soft_max = number(dict, "soft_max")) {
    ui.soft_max = std::min(as(*soft_max), ui.max);
    ui.soft_min = std::min(ui.soft_min, ui.soft_max);
  }
  if (const auto step = number(dict, "step")) {
    ui.step = decltype(ui.step)(*step);
  }
}

/* IDPropertyUIManager.update(**json), and its clear() without. */
EXPORT(bpy_idprop_ui_update) bool bpy_idprop_ui_update(StructRNA *type, ID *id, void *data, const char *name, const char *json)
{
  IDProperty *prop = with_ui_data(type, id, data, name);
  if (!prop) {
    return false;
  }
  if (!json) {
    IDP_ui_data_free(prop);
    return true;
  }
  const std::unique_ptr<Value> read = parsed(json);
  const DictionaryValue *dict = read ? read->as_dictionary_value() : nullptr;
  if (!dict) {
    return false;
  }
  if (const std::optional<StringRefNull> subtype = dict->lookup_str("subtype")) {
    RNA_enum_value_from_id(rna_enum_property_subtype_items, subtype->c_str(), &prop->ui_data->rna_subtype);
  }
  if (char *description = string(*dict, "description")) {
    MEM_SAFE_DELETE(prop->ui_data->description);
    prop->ui_data->description = description;
  }
  switch (IDP_ui_data_type(prop)) {
    case IDP_UI_DATA_TYPE_INT: {
      auto &ui = *reinterpret_cast<IDPropertyUIDataInt *>(prop->ui_data);
      read_limits(*dict, ui);
      read_default(*dict, ui.default_array, ui.default_array_len, ui.default_value);
      break;
    }
    case IDP_UI_DATA_TYPE_FLOAT: {
      auto &ui = *reinterpret_cast<IDPropertyUIDataFloat *>(prop->ui_data);
      read_limits(*dict, ui);
      ui.precision = int(number(*dict, "precision").value_or(ui.precision));
      read_default(*dict, ui.default_array, ui.default_array_len, ui.default_value);
      break;
    }
    case IDP_UI_DATA_TYPE_BOOLEAN: {
      auto &ui = *reinterpret_cast<IDPropertyUIDataBool *>(prop->ui_data);
      read_default(*dict, ui.default_array, ui.default_array_len, ui.default_value);
      break;
    }
    case IDP_UI_DATA_TYPE_STRING: {
      auto &ui = *reinterpret_cast<IDPropertyUIDataString *>(prop->ui_data);
      if (char *value = string(*dict, "default")) {
        MEM_SAFE_DELETE(ui.default_value);
        ui.default_value = value;
      }
      break;
    }
    case IDP_UI_DATA_TYPE_ID: {
      int id_type = 0;
      if (const std::optional<StringRefNull> value = dict->lookup_str("id_type");
          value && RNA_enum_value_from_id(rna_enum_id_type_items, value->c_str(), &id_type))
      {
        reinterpret_cast<IDPropertyUIDataID *>(prop->ui_data)->id_type = short(id_type);
      }
      break;
    }
    default:
      break;
  }
  return true;
}
