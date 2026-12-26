/* Open Shading Language in Cycles. The library is the side module osl.wasm, which the page loads when a scene first uses
 * it (src/render/osl.js): until then Cycles shades with SVM, and the Script nodes and Custom cameras whose shaders were to
 * be compiled wait for it. */
#include <Python.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <utility>
#include <vector>

#include "BKE_context.hh"
#include "BKE_global.hh"
#include "BKE_lib_id.hh"
#include "BKE_main.hh"
#include "BKE_main_invariants.hh"
#include "BKE_node.hh"
#include "BKE_node_runtime.hh"
#include "BKE_node_tree_update.hh"
#include "BLI_listbase.h"
#include "DEG_depsgraph.hh"
#include "DNA_camera_types.h"
#include "RE_engine.h"

#include "scene/osl.h"
#include "util/path.h"

#include <OpenColorIO/OpenColorIO.h>
#include <OpenImageIO/color.h>
namespace OCIO = OCIO_NAMESPACE;

#include <report-warning.h>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

/* Has the page load osl.wasm, `now` before it returns where it is called on the page's thread. cycles_osl_loaded says when
 * it has or could not. */
extern "C" __attribute__((import_module("env"), import_name("osl_load"))) void osl_load(bool now);
/* threads.cc */
bool threads_on_page();
bool threads_page_waits(int64_t ns);

CCL_NAMESPACE_BEGIN
bool osl_cancelled();
CCL_NAMESPACE_END

static std::atomic<bool> loaded = false;
static std::atomic<int> failures = 0;
static std::mutex mutex;
static std::condition_variable ended;

/* Whether a render or a bake runs that is cancelled. */
bool ccl::osl_cancelled()
{
  return blender::G.is_rendering && blender::G.is_break;
}

/* Until the page has loaded it or failed to (`failed`: how often it had before), the render is cancelled, or the page
 * itself waits and would never get to it. */
static void wait_for_page(const int failed)
{
  /* The page may need Python to get on. */
  PyThreadState *python = PyGILState_Check() ? PyEval_SaveThread() : nullptr;
  {
    std::unique_lock lock(mutex);
    while (!loaded && failures == failed && !ccl::osl_cancelled() && !threads_page_waits(500000000)) {
      ended.wait_for(lock, std::chrono::milliseconds(20));
    }
  }
  if (python) {
    PyEval_RestoreThread(python);
  }
}

CCL_NAMESPACE_BEGIN
bool osl_ready(const bool now)
{
  if (loaded) {
    return true;
  }
  const int failed = failures;
  osl_load(now);
  if (now && !threads_on_page()) {
    wait_for_page(failed);
  }
  if (now && !loaded && !ccl::osl_cancelled()) {
    report_warning("This is done without Open Shading Language, which is not loaded");
  }
  return loaded;
}
CCL_NAMESPACE_END

/* Whether each file that a transform of Blender's color configuration reads is there: OpenColorIO throws for one that is
 * not, holding its lock. */
static bool files_there(const OCIO::ConstConfigRcPtr &config, const char *space);
static bool files_there(const OCIO::ConstConfigRcPtr &config, const OCIO::ConstTransformRcPtr &transform)
{
  if (const auto group = OCIO::DynamicPtrCast<const OCIO::GroupTransform>(transform)) {
    for (int i = 0; i < group->getNumTransforms(); i++) {
      if (!files_there(config, group->getTransform(i))) {
        return false;
      }
    }
  }
  if (const auto space = OCIO::DynamicPtrCast<const OCIO::ColorSpaceTransform>(transform)) {
    return files_there(config, space->getSrc()) && files_there(config, space->getDst());
  }
  if (const auto file = OCIO::DynamicPtrCast<const OCIO::FileTransform>(transform)) {
    const OCIO::ConstContextRcPtr context = config->getCurrentContext();
    for (int i = 0; i < context->getNumSearchPaths(); i++) {
      if (ccl::path_exists(ccl::path_join(ccl::path_join(context->getWorkingDir(), context->getSearchPath(i)), file->getSrc()))) {
        return true;
      }
    }
    return false;
  }
  return true;
}
static bool files_there(const OCIO::ConstConfigRcPtr &config, const char *space)
{
  const OCIO::ConstColorSpaceRcPtr found = config->getColorSpace(space);
  return !found || (files_there(config, found->getTransform(OCIO::COLORSPACE_DIR_TO_REFERENCE)) &&
                    files_there(config, found->getTransform(OCIO::COLORSPACE_DIR_FROM_REFERENCE)));
}

struct BlenderColors : public OIIO::ColorProcessor {
  OCIO::ConstCPUProcessorRcPtr processor;
  void apply(float *data, int width, int height, int channels, OIIO::stride_t channel, OIIO::stride_t pixel, OIIO::stride_t row) const override
  {
    const OCIO::PackedImageDesc image(data, width, height, channels, OCIO::BIT_DEPTH_F32, channel, pixel, row);
    processor->apply(image);
  }
};

CCL_NAMESPACE_BEGIN
OIIO::ColorProcessorHandle osl_color_processor(const char *from, const char *to)
{
  const OCIO::ConstConfigRcPtr config = OCIO::GetCurrentConfig();
  if (!config->getColorSpace(from) || !config->getColorSpace(to)) {
    return nullptr;
  }
  for (const char *space : {from, to}) {
    if (!files_there(config, space)) {
      report_warning(string_printf("The files of the color space \"%s\" are not loaded", space).c_str());
      return nullptr;
    }
  }
  const auto colors = std::make_shared<BlenderColors>();
  colors->processor = config->getProcessor(from, to)->getDefaultCPUProcessor();
  return colors;
}
CCL_NAMESPACE_END

using namespace blender;

/* A Script node (its owner's session UID and its identifier) or a Custom camera (NO_NODE) whose shader waits. */
struct Waiting {
  uint owner;
  int node;
};
constexpr int NO_NODE = -1;
static std::vector<Waiting> waiting;

/* What the add-on updates them with (cycles/osl.py). */
static void (*script_node_update)(RenderEngine *engine, bNodeTree *ntree, bNode *node);
static void (*custom_camera_update)(RenderEngine *engine, Camera *camera);

/* Whether a script runs, whose next line may use what an update makes: one of the interface's waits for the library. */
static bool in_script()
{
  return PyGILState_Check() && PyEval_GetFrame();
}

static void update_script_node(RenderEngine *engine, bNodeTree *ntree, bNode *node)
{
  if (ccl::osl_ready(in_script())) {
    script_node_update(engine, ntree, node);
    return;
  }
  const ID *owner = BKE_id_owner_get(&ntree->id);
  waiting.push_back({(owner ? owner : &ntree->id)->session_uid, node->identifier});
}

static void update_custom_camera(RenderEngine *engine, Camera *camera)
{
  if (ccl::osl_ready(in_script())) {
    custom_camera_update(engine, camera);
    return;
  }
  waiting.push_back({camera->id.session_uid, NO_NODE});
}

/* A value as Open Shading Language's Python module gives it: a tuple for more than one, None without a default. */
template<class T, class F> static PyObject *python_value(const std::vector<T> &values, const int arraylen, F &&python)
{
  if (values.size() == 1 && !arraylen) {
    return python(values[0]);
  }
  PyObject *tuple = PyTuple_New(values.size());
  for (size_t i = 0; i < values.size(); i++) {
    PyTuple_SET_ITEM(tuple, i, python(values[i]));
  }
  return tuple;
}

/* A shader's parameters or a parameter's metadata, as the arguments of oslquery.py's _parameter. */
static PyObject *python_parameters(const std::vector<OSL::OSLQuery::Parameter> &parameters, const bool metadata = false)
{
  PyObject *list = PyList_New(0);
  for (const OSL::OSLQuery::Parameter &p : parameters) {
    const int arraylen = p.type.arraylen;
    PyObject *value = p.type.basetype == OSL::TypeDesc::INT   ? python_value(p.idefault, arraylen, [](int v) { return PyLong_FromLong(v); }) :
                      p.type.basetype == OSL::TypeDesc::FLOAT ? python_value(p.fdefault, arraylen, [](float v) { return PyFloat_FromDouble(v); }) :
                      p.type.basetype == OSL::TypeDesc::STRING ?
                                                                python_value(p.sdefault, arraylen, [](OSL::ustring v) { return PyUnicode_DecodeUTF8(v.c_str() ? v.c_str() : "", v.size(), "replace"); }) :
                                                                Py_NewRef(Py_None);
    PyObject *parameter = Py_BuildValue("{s:s,s:i,s:i,s:i,s:i,s:N}", "name", p.name.c_str(), "base", int(p.type.basetype), "aggregate", int(p.type.aggregate), "semantics",
                                        int(p.type.vecsemantics), "arraylen", arraylen, "value", value);
    if (!metadata) {
      PyObject *more = Py_BuildValue("{s:N,s:N,s:N,s:N,s:N}", "metadata", python_parameters(p.metadata, true), "isoutput", PyBool_FromLong(p.isoutput), "isclosure",
                                     PyBool_FromLong(p.isclosure), "isstruct", PyBool_FromLong(p.isstruct), "varlenarray", PyBool_FromLong(p.varlenarray));
      PyDict_Update(parameter, more);
      Py_DECREF(more);
    }
    PyList_Append(list, parameter);
    Py_DECREF(parameter);
  }
  return list;
}

/* _cycles.osl_query(path): the parameters of a compiled shader (.oso), None where it cannot be read. */
static PyObject *osl_query(PyObject * /*self*/, PyObject *path)
{
  const char *name = PyUnicode_AsUTF8(path);
  if (!name) {
    return nullptr;
  }
  OSL::OSLQuery query;
  if (!ccl::osl_ready(true) || !ccl::OSLManager::osl_query(query, name)) {
    Py_RETURN_NONE;
  }
  return python_parameters(query.parameters());
}

/* Called by cycles_start with Python's lock, once the add-on is enabled. */
void cycles_osl_start(PyObject *cycles)
{
  static PyMethodDef methods[] = {{"osl_query", osl_query, METH_O, ""}, {}};
  PyModule_AddFunctions(cycles, methods);
  RenderEngineType *type = RE_engines_find("CYCLES");
  script_node_update = std::exchange(type->update_script_node, update_script_node);
  custom_camera_update = std::exchange(type->update_custom_camera, update_custom_camera);
}

/* osl.wasm and Cycles' shaders are there, or could not be loaded. */
EXPORT(cycles_osl_loaded) void cycles_osl_loaded(const bool there)
{
  std::lock_guard lock(mutex);
  loaded = there;
  failures += !there;
  ended.notify_all();
}

/* Makes the updates that waited, their reports in the window manager's. Whether there were any. */
EXPORT(cycles_osl_update) bool cycles_osl_update(bContext *C)
{
  Main *bmain = CTX_data_main(C);
  RenderEngine *engine = RE_engine_create(RE_engines_find("CYCLES"));
  engine->reports = CTX_wm_reports(C);
  const std::vector<Waiting> updates = std::exchange(waiting, {});
  for (const Waiting &update : updates) {
    if (update.node == NO_NODE) {
      for (Camera &camera : bmain->cameras) {
        if (camera.id.session_uid == update.owner) {
          custom_camera_update(engine, &camera);
          DEG_id_tag_update(&camera.id, 0);
        }
      }
      continue;
    }
    FOREACH_NODETREE_BEGIN (bmain, ntree, id) {
      bNode *node = id->session_uid == update.owner ? ntree->node_by_id(update.node) : nullptr;
      if (node && node->is_type("ShaderNodeScript"_ustr)) {
        script_node_update(engine, ntree, node);
        BKE_ntree_update_tag_node_property(ntree, node);
        BKE_main_ensure_invariants(*bmain, ntree->id);
      }
    }
    FOREACH_NODETREE_END;
  }
  RE_engine_free(engine);
  return !updates.empty();
}
