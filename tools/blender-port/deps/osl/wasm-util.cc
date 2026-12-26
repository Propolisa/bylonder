/* port-override: OSL compiles a shader group through LLVM_Util, which drives LLVM; this LLVM_Util writes a WebAssembly
 * module instead, which every thread of the page instantiates over the shared memory (jit.h). Batched execution and
 * OptiX are not built, so their methods are not defined. */
#include <algorithm>
#include <cstring>
#include <deque>
#include <map>

#include <OSL/llvm_util.h>
#include <OpenImageIO/fmath.h>

#include "guard.h"
#include "jit.h"
#include "wasm-ir.h"

using llvm::BasicBlock;
using llvm::Function;
using llvm::Type;
using llvm::Value;

OSL_NAMESPACE_BEGIN
namespace pvt {

/* The largest array of a shader's, and the most data its layers pass on, in bytes: each thread has one. */
constexpr int64_t LARGEST = 16 << 20;

static void check(bool holds, const char *what)
{
  if (!holds) {
    stop_guarded(what);
  }
}

/* Types and values live as long as the LLVM_Util that made them. */
struct LLVM_Util::PerThreadInfo::Impl {};
class LLVM_Util::IRBuilder {
 public:
  std::deque<llvm::PointerType> types;
  std::deque<Value> values;
  std::deque<llvm::Constant> constants;
  std::deque<BasicBlock> blocks;
  std::deque<Function> functions;
  std::deque<llvm::Module> modules;
  std::map<std::pair<Type *, int64_t>, llvm::Constant *> pool;
  llvm::ExecutionEngine engine;
  BasicBlock *at = nullptr;

  Type *scalar(Type::ID id, unsigned size)
  {
    Type &t = types.emplace_back();
    t.id = id;
    t.size = t.align = size;
    return &t;
  }
  Value *add(Value::Op op, Type *type, Value *a = nullptr, Value *b = nullptr, Value *c = nullptr, int64_t imm = 0,
             uint8_t code = 0)
  {
    Value &v = values.emplace_back();
    v.op = op;
    v.type = type;
    v.a = a;
    v.b = b;
    v.c = c;
    v.imm = imm;
    v.code = code;
    v.block = at;
    check(at && at->end == BasicBlock::None, "an instruction outside a block");
    at->code.push_back(&v);
    return &v;
  }
  llvm::Constant *constant(Type *type, int64_t bits)
  {
    llvm::Constant *&c = pool[{type, bits}];
    if (!c) {
      c = &constants.emplace_back();
      c->type = type;
      c->imm = bits;
    }
    return c;
  }
  /* a op b, by the opcode for their type (none: 0). */
  Value *arithmetic(Value *a, Value *b, uint8_t i32, uint8_t i64, uint8_t f32);
};
static uint8_t of_type(const Type *type, uint8_t i32, uint8_t i64, uint8_t f32)
{
  return type->id == Type::F32 ? f32 : type->id == Type::I64 ? i64 : i32;
}
static bool is_const(const Value *v)
{
  return v->op == Value::Const && static_cast<const llvm::Constant *>(v)->elements.empty();
}

LLVM_Util::ScopedJitMemoryUser::ScopedJitMemoryUser() {}
LLVM_Util::ScopedJitMemoryUser::~ScopedJitMemoryUser() {}
LLVM_Util::PerThreadInfo::~PerThreadInfo() {}
size_t LLVM_Util::total_jit_memory_held()
{
  return 0;
}

LLVM_Util::LLVM_Util(const PerThreadInfo &, int debuglevel, int)
    : m_debug(debuglevel),
      m_llvm_module(nullptr),
      m_builder(new IRBuilder),
      m_current_function(nullptr),
      m_llvm_exec(nullptr),
      mDebugCU(nullptr)
{
  auto pointer = [this](Type *to) {
    Type *t = m_builder->scalar(Type::Ptr, sizeof(void *));
    t->elem = to;
    return (llvm::PointerType *)t;
  };
  m_llvm_type_void = m_builder->scalar(Type::Void, 0);
  m_llvm_type_bool = m_builder->scalar(Type::I1, 1);
  m_llvm_type_int8 = m_llvm_type_char = m_builder->scalar(Type::I8, 1);
  m_llvm_type_int16 = m_builder->scalar(Type::I16, 2);
  m_llvm_type_int = m_llvm_type_addrint = m_builder->scalar(Type::I32, 4);
  m_llvm_type_int64 = m_llvm_type_longlong = m_builder->scalar(Type::I64, 8);
  m_llvm_type_float = m_builder->scalar(Type::F32, 4);
  m_llvm_type_double = m_builder->scalar(Type::F64, 8);
  m_llvm_type_triple = type_struct(std::vector<Type *>(3, m_llvm_type_float), "Vec3");
  m_llvm_type_matrix = type_struct(std::vector<Type *>(16, m_llvm_type_float), "Matrix4");
  m_llvm_type_void_ptr = m_llvm_type_char_ptr = m_llvm_type_bool_ptr = m_llvm_type_int_ptr = m_llvm_type_int8_ptr =
      m_llvm_type_int64_ptr = m_llvm_type_float_ptr = m_llvm_type_longlong_ptr = m_llvm_type_triple_ptr =
          m_llvm_type_matrix_ptr = m_llvm_type_double_ptr = m_llvm_type_ustring_ptr = pointer(nullptr);
  m_llvm_type_real_ustring = m_llvm_type_void_ptr;
  ustring_rep(m_ustring_rep);
}
LLVM_Util::~LLVM_Util()
{
  delete m_builder;
}
/* A string is its hash, of the size of a pointer (OIIO's ustring::hash_t), as on a 64 bit machine. */
void LLVM_Util::ustring_rep(UstringRep rep)
{
  m_ustring_rep = rep;
  m_llvm_type_ustring = rep == UstringRep::hash ? m_llvm_type_int : m_llvm_type_void_ptr;
}
LLVM_Util::IRBuilder &LLVM_Util::builder()
{
  return *m_builder;
}

/* Modules, functions and blocks. */
llvm::Module *LLVM_Util::new_module(const char *)
{
  return &m_builder->modules.emplace_back();
}
llvm::ExecutionEngine *LLVM_Util::make_jit_execengine(std::string *, TargetISA, bool debugging_symbols, bool)
{
  /* The generator keeps the calls it inlines apart when there are debugging symbols; the module has none. */
  mDebugCU = debugging_symbols ? reinterpret_cast<llvm::DICompileUnit *>(this) : nullptr;
  return m_llvm_exec = &m_builder->engine;
}
void LLVM_Util::execengine(llvm::ExecutionEngine *exec)
{
  m_llvm_exec = exec;
}
TargetISA LLVM_Util::lookup_isa_by_name(string_view)
{
  return TargetISA::NONE;
}
const char *LLVM_Util::target_isa_name(TargetISA)
{
  return "wasm32";
}
bool LLVM_Util::supports_isa(TargetISA)
{
  return false;
}
void LLVM_Util::add_global_mapping(const char *, void *) {}
void LLVM_Util::validate_global_mappings(std::vector<std::string> &) {}
void LLVM_Util::InstallLazyFunctionCreator(void *(*)(const std::string &)) {}
void LLVM_Util::setup_optimization_passes(int, bool) {}
void LLVM_Util::do_optimize(std::string *) {}
void LLVM_Util::prune_and_internalize_module(std::unordered_set<Function *>, Linkage, std::string *) {}
bool LLVM_Util::debug_is_enabled() const
{
  return mDebugCU;
}
void LLVM_Util::debug_setup_compilation_unit(const char *) {}
void LLVM_Util::debug_push_function(const std::string &, ustring, int) {}
void LLVM_Util::debug_pop_function() {}
void LLVM_Util::debug_push_inlined_function(ustring, ustring, int) {}
void LLVM_Util::debug_pop_inlined_function() {}
void LLVM_Util::debug_set_location(ustring, int) {}
std::string LLVM_Util::bitcode_string(llvm::Module *)
{
  return {};
}
std::string LLVM_Util::bitcode_string(Function *)
{
  return {};
}
std::string LLVM_Util::module_string()
{
  return {};
}
void LLVM_Util::delete_func_body(Function *f)
{
  f->blocks.clear();
}
void LLVM_Util::new_builder(BasicBlock *block)
{
  m_builder->at = block ? block : new_basic_block();
}
void LLVM_Util::end_builder()
{
  m_builder->at = nullptr;
}

Function *LLVM_Util::make_function(const std::string &name, bool, Type *rettype, cspan<Type *> params, bool varargs)
{
  Function *&f = module()->functions[name];
  if (f) {
    return f;
  }
  f = &m_builder->functions.emplace_back();
  f->op = Value::Func;
  f->type = m_llvm_type_void_ptr;
  f->name = name;
  f->signature = type_function(rettype, params, varargs);
  for (Type *t : params) {
    Value &v = m_builder->values.emplace_back();
    v.op = Value::Arg;
    v.type = t;
    v.imm = v.local = f->params.size();
    f->params.push_back(&v);
  }
  module()->order.push_back(f);
  return f;
}
void LLVM_Util::add_function_mapping(Function *, void *) {}
Value *LLVM_Util::current_function_arg(int a)
{
  return m_current_function->params[a];
}

BasicBlock *LLVM_Util::new_basic_block(const std::string &)
{
  BasicBlock &b = m_builder->blocks.emplace_back();
  m_current_function->blocks.push_back(&b);
  return &b;
}
void LLVM_Util::set_insert_point(BasicBlock *block)
{
  m_builder->at = block;
}
BasicBlock *LLVM_Util::push_function(BasicBlock *after)
{
  m_return_block.push_back(after ? after : new_basic_block());
  return m_return_block.back();
}
void LLVM_Util::pop_function()
{
  m_builder->at = m_return_block.back();
  m_return_block.pop_back();
}
bool LLVM_Util::inside_function() const
{
  return !m_return_block.empty();
}
BasicBlock *LLVM_Util::return_block() const
{
  return m_return_block.back();
}
void LLVM_Util::push_loop(BasicBlock *step, BasicBlock *after)
{
  m_loop_step_block.push_back(step);
  m_loop_after_block.push_back(after);
}
void LLVM_Util::pop_loop()
{
  m_loop_step_block.pop_back();
  m_loop_after_block.pop_back();
}
BasicBlock *LLVM_Util::loop_step_block() const
{
  return m_loop_step_block.back();
}
BasicBlock *LLVM_Util::loop_after_block() const
{
  return m_loop_after_block.back();
}

void LLVM_Util::op_branch(BasicBlock *block)
{
  check(m_builder->at->end == BasicBlock::None, "a second branch out of a block");
  m_builder->at->end = BasicBlock::Branch;
  m_builder->at->to = block;
  m_builder->at = block;
}
void LLVM_Util::op_branch(Value *cond, BasicBlock *trueblock, BasicBlock *falseblock)
{
  BasicBlock *at = m_builder->at;
  check(at->end == BasicBlock::None, "a second branch out of a block");
  at->end = BasicBlock::Conditional;
  at->condition = cond;
  at->to = trueblock;
  at->otherwise = falseblock;
  m_builder->at = trueblock;
}
void LLVM_Util::op_return(Value *retval)
{
  check(!retval && m_builder->at->end == BasicBlock::None, "a return from an ended block");
  m_builder->at->end = BasicBlock::Return;
}

/* Types: natural alignment, as wasm32's C ABI lays structs out. */
Type *LLVM_Util::type_struct(cspan<Type *> types, const std::string &, bool is_packed)
{
  Type *t = m_builder->scalar(Type::Struct, 0);
  t->align = 1;
  for (Type *f : types) {
    if (!is_packed) {
      t->align = std::max(t->align, f->align);
      t->size = OIIO::round_to_multiple(t->size, f->align);
    }
    t->fields.push_back(f);
    t->offsets.push_back(t->size);
    t->size += f->size;
    check(t->size <= LARGEST, "its data takes too much memory");
  }
  t->size = OIIO::round_to_multiple(t->size, t->align);
  return t;
}
Type *LLVM_Util::type_array(Type *type, int n)
{
  check(int64_t(type->size) * n <= LARGEST, "an array is too large");
  Type *t = m_builder->scalar(Type::Array, type->size * n);
  t->align = type->align;
  t->elem = type;
  return t;
}
Type *LLVM_Util::type_struct_field_at_index(Type *type, int index)
{
  return type->fields[index];
}
llvm::PointerType *LLVM_Util::type_ptr(Type *)
{
  return m_llvm_type_void_ptr;
}
bool LLVM_Util::is_type_array(Type *type)
{
  return type->id == Type::Array;
}
Type *LLVM_Util::element_type_of(Type *type)
{
  return type->elem;
}
llvm::FunctionType *LLVM_Util::type_function(Type *rettype, cspan<Type *> params, bool varargs)
{
  Type *t = m_builder->scalar(Type::Func, 0);
  t->elem = rettype;
  t->varargs = varargs;
  t->fields.assign(params.begin(), params.end());
  return (llvm::FunctionType *)t;
}
llvm::PointerType *LLVM_Util::type_function_ptr(Type *rettype, cspan<Type *> params, bool varargs)
{
  Type *t = m_builder->scalar(Type::Ptr, sizeof(void *));
  t->elem = type_function(rettype, params, varargs);
  return (llvm::PointerType *)t;
}
Type *LLVM_Util::llvm_typeof(Value *val) const
{
  return val->type;
}
size_t LLVM_Util::llvm_sizeof(Type *type) const
{
  return type->size;
}
size_t LLVM_Util::llvm_alignmentof(Type *type) const
{
  return type->align;
}
void LLVM_Util::validate_struct_data_layout(Type *type, const std::vector<unsigned int> &expected)
{
  check(type->offsets == expected, "a struct is laid out differently");
}
Type *LLVM_Util::llvm_type(const TypeDesc &typedesc)
{
  TypeDesc t = typedesc.elementtype();
  Type *lt = t == TypeDesc::FLOAT                          ? type_float() :
             t == TypeDesc::INT                            ? type_int() :
             t == TypeDesc::STRING                         ? type_ustring() :
             t.aggregate == TypeDesc::VEC3                 ? type_triple() :
             t.aggregate == TypeDesc::MATRIX44             ? type_matrix() :
             t == TypeDesc::NONE                           ? type_void() :
             t == TypeDesc::UINT8                          ? type_char() :
             t == TypeDesc::UINT64 || t == TypeDesc::INT64 ? type_longlong() :
             t == TypeDesc::PTR                            ? type_void_ptr() :
                                                             nullptr;
  check(lt, "a type of no use to a shader");
  return typedesc.arraylen ? type_array(lt, typedesc.arraylen) : lt;
}

/* Constants. */
llvm::Constant *LLVM_Util::constant(float f)
{
  return m_builder->constant(m_llvm_type_float, OSL::bitcast<int32_t>(f));
}
llvm::Constant *LLVM_Util::constant64(double f)
{
  return m_builder->constant(m_llvm_type_double, OSL::bitcast<int64_t>(f));
}
llvm::Constant *LLVM_Util::constant(int32_t i)
{
  return m_builder->constant(m_llvm_type_int, i);
}
llvm::Constant *LLVM_Util::constant(uint32_t i)
{
  return constant(int32_t(i));
}
llvm::Constant *LLVM_Util::constant(size_t i)
{
  return constant(int32_t(i));
}
llvm::Constant *LLVM_Util::constant8(int8_t i)
{
  return m_builder->constant(m_llvm_type_int8, i);
}
llvm::Constant *LLVM_Util::constant8(uint8_t i)
{
  return constant8(int8_t(i));
}
llvm::Constant *LLVM_Util::constant16(int16_t i)
{
  return m_builder->constant(m_llvm_type_int16, i);
}
llvm::Constant *LLVM_Util::constant16(uint16_t i)
{
  return constant16(int16_t(i));
}
llvm::Constant *LLVM_Util::constant64(uint64_t i)
{
  return constanti64(i);
}
llvm::Constant *LLVM_Util::constanti64(int64_t i)
{
  return m_builder->constant(m_llvm_type_int64, i);
}
llvm::Constant *LLVM_Util::constant_bool(bool b)
{
  return m_builder->constant(m_llvm_type_bool, b);
}
llvm::Constant *LLVM_Util::constant(const TypeDesc &type)
{
  return constanti64(OSL::bitcast<int64_t>(type));
}
llvm::Constant *LLVM_Util::void_ptr_null()
{
  return m_builder->constant(m_llvm_type_void_ptr, 0);
}
Value *LLVM_Util::constant_ptr(void *p, llvm::PointerType *type)
{
  return m_builder->constant(type ? type : m_llvm_type_void_ptr, int32_t(size_t(p)));
}
Value *LLVM_Util::constant(ustring s)
{
  return m_ustring_rep == UstringRep::hash ? constant(int32_t(s.hash())) : constant_ptr((void *)s.c_str());
}
llvm::Constant *LLVM_Util::constant_array(cspan<llvm::Constant *> constants)
{
  llvm::Constant &c = m_builder->constants.emplace_back();
  c.type = type_array(constants[0]->type, constants.size());
  c.elements.assign(constants.begin(), constants.end());
  return &c;
}
/* A constant's data, in the module's memory from its first use on (getPointerToFunction): its address is known only
 * then, so what refers to it is the value itself. */
llvm::GlobalVariable *LLVM_Util::create_global_constant(llvm::Constant *initializer, const std::string &)
{
  llvm::Constant &g = m_builder->constants.emplace_back();
  g.type = m_llvm_type_void_ptr;
  g.elements = initializer->elements;
  return (llvm::GlobalVariable *)&g;
}

/* Pointers. */
Value *LLVM_Util::ptr_to_cast(Value *val, Type *, const std::string &)
{
  return val;
}
Value *LLVM_Util::ptr_cast(Value *val, Type *, const std::string &)
{
  return val;
}
Value *LLVM_Util::ptr_cast(Value *val, const TypeDesc &, const std::string &)
{
  return val;
}
Value *LLVM_Util::void_ptr(Value *val, const std::string &)
{
  return val;
}
Value *LLVM_Util::int_to_ptr_cast(Value *val)
{
  return val;
}
Value *LLVM_Util::ptr_to_int64_cast(Value *ptr)
{
  /* Only to store a string, whose hash is a pointer's size. */
  return ptr;
}

Value *LLVM_Util::offset_ptr(Value *ptr, int offset, Type *)
{
  if (!offset) {
    return ptr;
  }
  if (ptr->op == Value::PtrAdd) {
    return offset_ptr(ptr->a, offset + ptr->imm);
  }
  return m_builder->add(Value::PtrAdd, m_llvm_type_void_ptr, ptr, nullptr, nullptr, offset);
}
Value *LLVM_Util::offset_ptr(Value *ptr, Value *offset, Type *)
{
  if (is_const(offset)) {
    return offset_ptr(ptr, int(offset->imm));
  }
  if (offset->type == m_llvm_type_int64) {
    offset = m_builder->add(Value::Unary, m_llvm_type_int, offset, nullptr, nullptr, 0, I32_WRAP_I64);
  }
  /* The constant part stays outside, so an access adds it as its own offset. */
  if (ptr->op == Value::PtrAdd) {
    return offset_ptr(offset_ptr(ptr->a, offset), int(ptr->imm));
  }
  return m_builder->add(Value::Binary, m_llvm_type_void_ptr, ptr, offset, nullptr, 0, I32_ADD);
}
Value *LLVM_Util::GEP(Type *type, Value *ptr, Value *elem, const std::string &)
{
  return offset_ptr(ptr, op_mul(elem, constant(int(type->size))));
}
Value *LLVM_Util::GEP(Type *type, Value *ptr, int elem, const std::string &)
{
  return offset_ptr(ptr, int(elem * type->size));
}
static int field_offset(Type *&type, int index)
{
  const int offset = type->id == Type::Struct ? type->offsets[index] : index * type->elem->size;
  type = type->id == Type::Struct ? type->fields[index] : type->elem;
  return offset;
}
Value *LLVM_Util::GEP(Type *type, Value *ptr, int elem1, int elem2, const std::string &)
{
  int offset = elem1 * type->size;
  offset += field_offset(type, elem2);
  return offset_ptr(ptr, offset);
}
Value *LLVM_Util::GEP(Type *type, Value *ptr, int elem1, int elem2, int elem3, const std::string &)
{
  int offset = elem1 * type->size;
  offset += field_offset(type, elem2);
  offset += field_offset(type, elem3);
  return offset_ptr(ptr, offset);
}

/* Memory. An alloca belongs to the function, as every one is of a constant size. */
Value *LLVM_Util::op_alloca(Type *type, int n, const std::string &, int align)
{
  check(int64_t(type->size) * n <= LARGEST, "an array is too large");
  Value &v = m_builder->values.emplace_back();
  v.op = Value::Alloca;
  v.type = m_llvm_type_void_ptr;
  v.imm = type->size * n;
  v.align = std::max<unsigned>(type->align, align);
  m_current_function->allocas.push_back(&v);
  return &v;
}
Value *LLVM_Util::op_alloca(const TypeDesc &type, int n, const std::string &name, int align)
{
  return op_alloca(llvm_type(type.elementtype()), n * type.numelements(), name, align);
}
Value *LLVM_Util::op_load(Type *type, Value *ptr, const std::string &)
{
  return m_builder->add(Value::Load, type, ptr);
}
void LLVM_Util::op_store(Value *val, Value *ptr)
{
  m_builder->add(Value::Store, m_llvm_type_void, ptr, val);
}
void LLVM_Util::op_memset(Value *ptr, int val, int len, int align)
{
  op_memset(ptr, val, constant(len), align);
}
void LLVM_Util::op_memset(Value *ptr, int val, Value *len, int)
{
  m_builder->add(Value::Set, m_llvm_type_void, ptr, len, nullptr, val);
}
void LLVM_Util::op_memcpy(Value *dst, Value *src, int len, int)
{
  op_memcpy(dst, 1, src, 1, len);
}
void LLVM_Util::op_memcpy(Value *dst, int, Value *src, int, int len)
{
  m_builder->add(Value::Copy, m_llvm_type_void, dst, src, nullptr, len);
}

/* Calls. */
Value *LLVM_Util::call_function(const char *name, cspan<Value *> args)
{
  auto it = module()->functions.find(name);
  check(it != module()->functions.end(), name);
  return call_function(it->second, args);
}
Value *LLVM_Util::call_function(Value *func, cspan<Value *> args)
{
  Type *signature = func->op == Value::Func ? static_cast<Function *>(func)->signature : func->type->elem;
  std::vector<Value *> passed(args.begin(), args.end());
  if (signature->varargs) {
    /* The C ABI: the variable arguments in the caller's frame, promoted and aligned, behind a pointer. */
    const size_t fixed = signature->fields.size();
    int size = 0;
    std::vector<int> offsets;
    for (size_t i = fixed; i < passed.size(); i++) {
      if (passed[i]->type == m_llvm_type_float) {
        passed[i] = op_float_to_double(passed[i]);
      }
      size = OIIO::round_to_multiple(size, std::max(4u, passed[i]->type->size));
      offsets.push_back(size);
      size += std::max(4u, passed[i]->type->size);
    }
    Value *buffer = size ? op_alloca(m_llvm_type_int8, size, "", 8) : (Value *)void_ptr_null();
    for (size_t i = fixed; i < passed.size(); i++) {
      op_store(passed[i], offset_ptr(buffer, offsets[i - fixed]));
    }
    passed.resize(fixed);
    passed.push_back(buffer);
  }
  check(passed.size() == signature->fields.size() + signature->varargs, "a call with other arguments than declared");
  Value *call = m_builder->add(func->op == Value::Func ? Value::Call : Value::CallPtr, signature->elem, func);
  call->args = std::move(passed);
  return call;
}
void LLVM_Util::mark_fast_func_call(Value *) {}

/* Arithmetic. */
Value *LLVM_Util::IRBuilder::arithmetic(Value *a, Value *b, uint8_t i32, uint8_t i64, uint8_t f32)
{
  const uint8_t code = of_type(a->type, i32, i64, f32);
  check(a->type == b->type && code, "an operation on types it does not take");
  if (a->type->id == Type::I32 && is_const(a) && is_const(b)) {
    const uint32_t x = a->imm, y = b->imm;
    if (code == I32_ADD || code == I32_SUB || code == I32_MUL) {
      return constant(a->type, int32_t(code == I32_ADD ? x + y : code == I32_SUB ? x - y : x * y));
    }
  }
  return add(Value::Binary, a->type, a, b, nullptr, 0, code);
}
#define BINARY(name, i32, i64, f32) \
  Value *LLVM_Util::name(Value *a, Value *b) \
  { \
    return m_builder->arithmetic(a, b, i32, i64, f32); \
  }
BINARY(op_add, I32_ADD, I64_ADD, F32_ADD)
BINARY(op_sub, I32_SUB, I64_SUB, F32_SUB)
BINARY(op_mul, I32_MUL, I64_MUL, F32_MUL)
BINARY(op_and, I32_AND, 0, 0)
BINARY(op_or, I32_OR, 0, 0)
BINARY(op_xor, I32_XOR, 0, 0)
BINARY(op_shl, I32_SHL, 0, 0)
BINARY(op_shr, I32_SHR_S, 0, 0)
Value *LLVM_Util::op_div(Value *a, Value *b)
{
  /* The least integer by -1 traps; its negation wraps. */
  if (b->type == m_llvm_type_int && is_const(b) && int32_t(b->imm) == -1) {
    return op_neg(a);
  }
  return m_builder->arithmetic(a, b, I32_DIV_S, 0, F32_DIV);
}
Value *LLVM_Util::op_mod(Value *a, Value *b)
{
  return a->type == m_llvm_type_float ? call_function("osl_fmod_fff", a, b) :
                                        m_builder->add(Value::Binary, a->type, a, b, nullptr, 0, I32_REM_S);
}
#define UNARY(v, type, code) m_builder->add(Value::Unary, type, v, nullptr, nullptr, 0, code)
Value *LLVM_Util::op_neg(Value *a)
{
  return a->type == m_llvm_type_float ? UNARY(a, a->type, F32_NEG) : op_sub(constant(0), a);
}
Value *LLVM_Util::op_not(Value *a)
{
  return a->type == m_llvm_type_bool ? UNARY(a, a->type, I32_EQZ) : op_xor(a, constant(-1));
}
Value *LLVM_Util::op_fabs(Value *v)
{
  return UNARY(v, v->type, F32_ABS);
}
Value *LLVM_Util::op_int8_to_int(Value *a)
{
  return a->type == m_llvm_type_int8 ? UNARY(a, m_llvm_type_int, I32_EXTEND8_S) : a;
}
Value *LLVM_Util::op_int_to_int8(Value *a)
{
  return a->type == m_llvm_type_int ? UNARY(a, m_llvm_type_int8, I32_EXTEND8_S) : a;
}
Value *LLVM_Util::op_float_to_int(Value *a)
{
  return a->type == m_llvm_type_float ? UNARY(a, m_llvm_type_int, PREFIXED) : a;
}
Value *LLVM_Util::op_float_to_double(Value *a)
{
  return UNARY(a, m_llvm_type_double, F64_PROMOTE_F32);
}
Value *LLVM_Util::op_int_to_longlong(Value *a)
{
  return UNARY(a, m_llvm_type_int64, I64_EXTEND_I32_S);
}
Value *LLVM_Util::op_int_to_float(Value *a)
{
  return a->type == m_llvm_type_float ? a : UNARY(a, m_llvm_type_float, F32_CONVERT_I32_S);
}
Value *LLVM_Util::op_bool_to_int(Value *a)
{
  return a->type != m_llvm_type_bool ? a : op_select(a, constant(1), constant(0));
}
Value *LLVM_Util::op_bool_to_float(Value *a)
{
  return op_int_to_float(op_bool_to_int(a));
}
Value *LLVM_Util::op_int_to_bool(Value *a)
{
  return a->type == m_llvm_type_bool ? a : op_ne(a, constant(0));
}
Value *LLVM_Util::op_select(Value *cond, Value *a, Value *b)
{
  return m_builder->add(Value::Select, a->type, a, b, cond);
}
Value *LLVM_Util::op_zero_if(Value *cond, Value *v)
{
  return op_select(cond, v->type == m_llvm_type_float ? (Value *)constant(0.0f) : (Value *)constant(0), v);
}

/* Comparisons. An unordered one (LLVM's U predicates) holds when either side is NaN: the opposite ordered one, negated.
 */
#define COMPARE(name, i32, i64, f32, opposite) \
  Value *LLVM_Util::name(Value *a, Value *b, bool ordered) \
  { \
    const bool negated = a->type == m_llvm_type_float && !ordered; \
    const uint8_t code = negated ? opposite : of_type(a->type, i32, i64, f32); \
    Value *result = m_builder->add(Value::Binary, m_llvm_type_bool, a, b, nullptr, 0, code); \
    return negated ? op_not(result) : result; \
  }
COMPARE(op_gt, I32_GT_S, I64_GT_S, F32_GT, F32_LE)
COMPARE(op_lt, I32_LT_S, I64_LT_S, F32_LT, F32_GE)
COMPARE(op_ge, I32_GE_S, I64_GE_S, F32_GE, F32_LT)
COMPARE(op_le, I32_LE_S, I64_LE_S, F32_LE, F32_GT)
Value *LLVM_Util::op_eq(Value *a, Value *b, bool ordered)
{
  if (a->type == m_llvm_type_float && !ordered) {
    return op_not(op_ne(a, b, true));
  }
  return m_builder->add(Value::Binary, m_llvm_type_bool, a, b, nullptr, 0, of_type(a->type, I32_EQ, I64_EQ, F32_EQ));
}
Value *LLVM_Util::op_ne(Value *a, Value *b, bool ordered)
{
  if (a->type == m_llvm_type_float && ordered) {
    return op_or(op_lt(a, b, true), op_gt(a, b, true));
  }
  return m_builder->add(Value::Binary, m_llvm_type_bool, a, b, nullptr, 0, of_type(a->type, I32_NE, I64_NE, F32_NE));
}

/* The module: written once, when the first function's address is asked for. */
void *LLVM_Util::getPointerToFunction(Function *func)
{
  llvm::Module &m = *module();
  if (m.table_base < 0) {
    m.table_base = write_wasm_module(m);
  }
  return reinterpret_cast<void *>(size_t(m.table_base + func->local));
}

}  // namespace pvt
OSL_NAMESPACE_END
