/* What OSL's code generator names of LLVM (types, values, blocks, functions), as a small IR that LLVM_Util
 * (wasm-util.cc) builds and wasm-writer.cc writes WebAssembly from. Pointers are opaque, as in LLVM since 17. */
#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

namespace llvm {

class Type {
 public:
  enum ID : uint8_t { Void, I1, I8, I16, I32, I64, F32, F64, Ptr, Array, Struct, Func };
  ID id = Void;
  unsigned size = 0;
  unsigned align = 1;
  /* Array: the element. Func: the result. Ptr to a function: its type. */
  Type *elem = nullptr;
  bool varargs = false;
  /* Struct: the fields and their offsets. Func: the parameters. */
  std::vector<Type *> fields;
  std::vector<unsigned> offsets;
};
class PointerType : public Type {};
class FunctionType : public Type {};
class VectorType : public Type {};

class BasicBlock;

class Value {
 public:
  enum Op : uint8_t { Const, Arg, Func, Alloca, PtrAdd, Load, Store, Unary, Binary, Select, Call, CallPtr, Set, Copy };
  Type *type = nullptr;
  Op op = Const;
  /* Unary, Binary: the WebAssembly opcode. */
  uint8_t code = 0;
  Value *a = nullptr, *b = nullptr, *c = nullptr;
  /* Const: the bits. Arg: its index. PtrAdd: the offset. Set: the byte. Copy: the length. Alloca: its size. */
  int64_t imm = 0;
  unsigned align = 4;
  std::vector<Value *> args;
  BasicBlock *block = nullptr;

  /* The writer's: how often it is used, whether by another block than its own, its local and the reads of it left, and
   * whether it is written where it is used, as nothing it reads (as of its `epoch`) has been written until then. */
  int uses = 0, local = -1, reads = 0, epoch = 0;
  bool shared = false, tree = false;
  /* An alloca's: what holds it, locals (an index in FunctionWriter::slots) or its place in the stack frame. */
  static constexpr int UNKNOWN = -1, IN_MEMORY = -2;
  int slots = UNKNOWN, frame = -1;

  Type *getType() const
  {
    return type;
  }
  void setName(const std::string & /*name*/) {}
};
class Constant : public Value {
 public:
  std::vector<Constant *> elements;
};
class GlobalVariable : public Constant {};

class BasicBlock {
 public:
  std::vector<Value *> code;
  /* The end: a branch (to), a conditional one (condition, to, otherwise) or a return (neither). */
  enum End : uint8_t { None, Branch, Conditional, Return } end = None;
  Value *condition = nullptr;
  BasicBlock *to = nullptr, *otherwise = nullptr;

  /* The writer's: its place in reverse postorder, the branches to it from before it, whether one comes from after it,
   * and the dominator tree. */
  int order = -1, forward = 0;
  bool header = false;
  BasicBlock *idom = nullptr;
  std::vector<BasicBlock *> dominated;
};

class Function : public Constant {
 public:
  std::string name;
  FunctionType *signature = nullptr;
  std::vector<Value *> params;
  std::vector<BasicBlock *> blocks;
  std::vector<Value *> allocas;
  int index = -1;
  bool defined() const
  {
    return !blocks.empty();
  }
};

class LLVMContext {};
class ExecutionEngine {};

class Module {
 public:
  std::unordered_map<std::string, Function *> functions;
  std::vector<Function *> order;
  int table_base = -1;
};

}  // namespace llvm

/* WebAssembly's opcodes, the ones used. */
enum WasmOp : uint8_t {
  UNREACHABLE = 0x00, BLOCK = 0x02, LOOP, IF, ELSE, END = 0x0b, BR, RETURN = 0x0f, CALL, CALL_INDIRECT, DROP = 0x1a, SELECT,
  LOCAL_GET = 0x20, LOCAL_SET, LOCAL_TEE, GLOBAL_GET, GLOBAL_SET,
  I32_LOAD = 0x28, I64_LOAD, F32_LOAD, F64_LOAD, I32_LOAD8_S, I32_LOAD8_U, I32_LOAD16_S,
  I32_STORE = 0x36, I64_STORE, F32_STORE, F64_STORE, I32_STORE8, I32_STORE16,
  I32_CONST = 0x41, I64_CONST, F32_CONST, F64_CONST,
  I32_EQZ = 0x45, I32_EQ, I32_NE, I32_LT_S, I32_LT_U, I32_GT_S, I32_GT_U, I32_LE_S, I32_LE_U, I32_GE_S, I32_GE_U,
  I64_EQ = 0x51, I64_NE, I64_LT_S, I64_LT_U, I64_GT_S, I64_GT_U, I64_LE_S, I64_LE_U, I64_GE_S, I64_GE_U,
  F32_EQ = 0x5b, F32_NE, F32_LT, F32_GT, F32_LE, F32_GE,
  I32_ADD = 0x6a, I32_SUB, I32_MUL, I32_DIV_S, I32_DIV_U, I32_REM_S, I32_REM_U, I32_AND, I32_OR, I32_XOR, I32_SHL, I32_SHR_S,
  I64_ADD = 0x7c, I64_SUB, I64_MUL,
  F32_ABS = 0x8b, F32_NEG, F32_ADD = 0x92, F32_SUB, F32_MUL, F32_DIV,
  I32_WRAP_I64 = 0xa7, I64_EXTEND_I32_S = 0xac, F32_CONVERT_I32_S = 0xb2, F64_PROMOTE_F32 = 0xbb,
  I32_REINTERPRET_F32 = 0xbc, F32_REINTERPRET_I32 = 0xbe, I32_EXTEND8_S = 0xc0, I32_EXTEND16_S,
  /* The prefix of i32.trunc_sat_f32_s and the memory's copy and fill. */
  PREFIXED = 0xfc,
};
