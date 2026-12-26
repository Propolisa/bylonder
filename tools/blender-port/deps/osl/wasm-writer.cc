/* Writes the functions OSL's generator made (wasm-ir.h) as a WebAssembly module: control flow by the dominator tree
 * (N. Ramsey, Beyond Relooper, ICFP 2022), scalars whose address nothing takes in locals, the others in a stack frame.
 */
#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <map>
#include <utility>

#include "guard.h"
#include "jit.h"
#include "wasm-ir.h"

using namespace llvm;

namespace {

/* The most memory a shader group's functions, which call each other, have for their variables: oneTBB's workers, which
 * Cycles renders on, have stacks of 2 MB. */
constexpr int64_t MOST_MEMORY = 1 << 20;
/* The locals V8 takes. */
constexpr int MOST_LOCALS = 50000;
/* The index of osl_loop_rounds (jit.cc) in every module. */
constexpr int MORE_ROUNDS = 0;

enum : uint8_t { I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, EMPTY = 0x40 };
uint8_t valtype(const Type *t)
{
  return t->id == Type::I64 ? I64 : t->id == Type::F32 ? F32 : t->id == Type::F64 ? F64 : I32;
}

struct Bytes : std::vector<uint8_t> {
  void byte(uint8_t b)
  {
    push_back(b);
  }
  void u(uint64_t v)
  {
    do {
      byte(uint8_t(v & 0x7f) | (v > 0x7f ? 0x80 : 0));
      v >>= 7;
    } while (v);
  }
  void s(int64_t v)
  {
    for (bool more = true; more;) {
      const uint8_t b = v & 0x7f;
      v >>= 7;
      more = !((v == 0 && !(b & 0x40)) || (v == -1 && (b & 0x40)));
      byte(b | (more ? 0x80 : 0));
    }
  }
  void raw(const void *data, size_t size)
  {
    insert(end(), (const uint8_t *)data, (const uint8_t *)data + size);
  }
  void append(const Bytes &other)
  {
    insert(end(), other.begin(), other.end());
  }
  void name(const std::string &n)
  {
    u(n.size()), raw(n.data(), n.size());
  }
  void section(int id, const Bytes &body)
  {
    byte(id), u(body.size()), append(body);
  }
};

struct ModuleWriter {
  std::map<std::vector<uint8_t>, int> types;
  Bytes type_section;
  std::vector<Function *> imports, defined;
  /* The stack frames of its functions. */
  int64_t memory = 0;
  bool calls_pointers = false;

  int signature(const Type *f)
  {
    Bytes b;
    b.byte(0x60);
    b.u(f->fields.size() + f->varargs);
    for (const Type *p : f->fields) {
      b.byte(valtype(p));
    }
    if (f->varargs) {
      b.byte(I32);
    }
    b.u(f->elem->id != Type::Void);
    if (f->elem->id != Type::Void) {
      b.byte(valtype(f->elem));
    }
    auto [it, added] = types.try_emplace(b, types.size());
    if (added) {
      type_section.append(b);
    }
    return it->second;
  }
};

/* A local's worth of an alloca: a scalar at an offset. */
struct Slot {
  int offset, size, local;
  uint8_t type;
};

struct FunctionWriter {
  ModuleWriter &module;
  Function &f;
  Bytes code;
  /* The blocks in reverse postorder. */
  std::vector<BasicBlock *> order;
  /* The locals of the allocas held in them, by Value::slots. */
  std::vector<std::vector<Slot>> slots;
  /* The types of the locals past the parameters, and those free again, by type. */
  std::vector<uint8_t> locals;
  std::map<uint8_t, std::vector<int>> idle;
  /* The code is written twice: first to count the reads of each value, then with locals that are free after the last.
   */
  bool counting = true;
  int64_t frame = 0;
  int frame_local = -1, scratch = -1, iterations = -1;

  FunctionWriter(ModuleWriter &module, Function &f) : module(module), f(f) {}

  int local(uint8_t type)
  {
    locals.push_back(type);
    return f.params.size() + locals.size() - 1;
  }
  void keep(Value *v)
  {
    std::vector<int> &free = idle[valtype(v->type)];
    if (free.empty()) {
      v->local = local(valtype(v->type));
    }
    else {
      v->local = free.back();
      free.pop_back();
    }
    set(v->local);
  }
  void read(Value *v)
  {
    check(v->local >= 0, "a value used where it does not reach");
    get(v->local);
    if (counting) {
      v->reads++;
    }
    else if (!--v->reads && !v->shared) {
      idle[valtype(v->type)].push_back(v->local);
    }
  }
  void check(bool holds, const char *what) const
  {
    if (!holds) {
      stop_guarded(f.name + ": " + what);
    }
  }

  /* Control flow. */
  void visit(BasicBlock *entry)
  {
    std::vector<std::pair<BasicBlock *, int>> stack{{entry, 0}};
    entry->order = 0;
    while (!stack.empty()) {
      auto &[b, next] = stack.back();
      BasicBlock *to = next == 0 ? b->to : next == 1 ? b->otherwise : nullptr;
      check(b->end != BasicBlock::None, "a block without an end");
      if (next++ > 1) {
        order.push_back(b);
        stack.pop_back();
      }
      else if (to && to->order < 0) {
        to->order = 0;
        stack.push_back({to, 0});
      }
    }
    std::reverse(order.begin(), order.end());
    for (size_t i = 0; i < order.size(); i++) {
      order[i]->order = i;
    }
  }
  static BasicBlock *common(BasicBlock *a, BasicBlock *b)
  {
    while (a != b) {
      (a->order > b->order ? a : b) = (a->order > b->order ? a : b)->idom;
    }
    return a;
  }
  void analyze()
  {
    visit(f.blocks.front());
    std::vector<std::vector<BasicBlock *>> from(order.size());
    for (BasicBlock *b : order) {
      for (BasicBlock *to : {b->to, b->otherwise}) {
        if (to) {
          from[to->order].push_back(b);
        }
      }
    }
    order[0]->idom = order[0];
    /* One pass is enough for a reducible graph visited in this order; the check below fails on any other. */
    for (size_t i = 1; i < order.size(); i++) {
      for (BasicBlock *b : from[i]) {
        if (b->order < int(i)) {
          order[i]->idom = order[i]->idom ? common(order[i]->idom, b) : b;
        }
      }
    }
    for (size_t i = 1; i < order.size(); i++) {
      order[i]->idom->dominated.push_back(order[i]);
    }
    for (size_t i = 0; i < order.size(); i++) {
      for (BasicBlock *b : from[i]) {
        if (b->order < int(i)) {
          order[i]->forward++;
          continue;
        }
        order[i]->header = true;
        BasicBlock *up = b;
        while (up != order[i] && up != order[0]) {
          up = up->idom;
        }
        check(up == order[i], "a loop entered in its middle");
      }
    }
  }

  static bool is_const(const Value *v)
  {
    return v->op == Value::Const;
  }
  static bool pure(const Value *v)
  {
    return v->op == Value::Load || v->op == Value::Unary || v->op == Value::Binary || v->op == Value::Select;
  }
  /* What a pointer with constant offsets starts from. */
  static Value *base_of(Value *p)
  {
    while (p && p->op == Value::PtrAdd) {
      p = p->a;
    }
    return p;
  }

  /* Memory in locals: an alloca whose accesses are scalars at constant offsets that do not overlap. */
  static Value *alloca_of(Value *p, int &offset)
  {
    offset = p->op == Value::PtrAdd ? p->imm : 0;
    Value *base = p->op == Value::PtrAdd ? p->a : p;
    return base->op == Value::Alloca ? base : nullptr;
  }
  static constexpr int LARGEST_IN_LOCALS = 256, LARGEST_UNROLLED = 64;
  void in_memory(Value *p)
  {
    int offset;
    if (Value *a = p ? alloca_of(p, offset) : nullptr) {
      a->slots = Value::IN_MEMORY;
    }
  }
  void access(Value *p, const Type *t)
  {
    int offset;
    Value *a = alloca_of(p, offset);
    if (!a || a->slots == Value::IN_MEMORY) {
      return;
    }
    const int size = t->size;
    if (a->imm > LARGEST_IN_LOCALS || offset < 0 || offset + size > a->imm) {
      return in_memory(a);
    }
    if (a->slots == Value::UNKNOWN) {
      a->slots = slots.size();
      slots.emplace_back();
    }
    for (Slot &s : slots[a->slots]) {
      if (s.offset == offset && s.size == size && s.type == valtype(t)) {
        return;
      }
      if (s.offset < offset + size && offset < s.offset + s.size) {
        return in_memory(a);
      }
    }
    slots[a->slots].push_back({offset, size, -1, valtype(t)});
  }
  Slot *slot(Value *p, int more = 0)
  {
    int offset;
    Value *a = alloca_of(p, offset);
    if (a && a->slots >= 0) {
      for (Slot &s : slots[a->slots]) {
        if (s.offset == offset + more) {
          return &s;
        }
      }
    }
    return nullptr;
  }
  bool in_locals(Value *p)
  {
    int offset;
    Value *a = alloca_of(p, offset);
    return a && a->slots >= 0;
  }
  void find_slots()
  {
    for (BasicBlock *b : order) {
      for (Value *v : b->code) {
        switch (v->op) {
          case Value::Load:
            access(v->a, v->type);
            break;
          case Value::Store:
            access(v->a, v->b->type);
            in_memory(v->b);
            break;
          case Value::Set:
            if (!is_const(v->b) || v->imm != 0) {
              in_memory(v->a);
            }
            break;
          case Value::Copy:
            if (v->imm % 4 || v->imm > LARGEST_UNROLLED) {
              in_memory(v->a), in_memory(v->b);
            }
            break;
          case Value::PtrAdd:
            break;
          default:
            in_memory(v->a), in_memory(v->b), in_memory(v->c);
            for (Value *arg : v->args) {
              in_memory(arg);
            }
        }
      }
    }
    std::vector<Value *> copies;
    for (BasicBlock *b : order) {
      std::copy_if(b->code.begin(), b->code.end(), std::back_inserter(copies),
                   [](Value *v) { return v->op == Value::Copy; });
    }
    /* A copied word is of the type it has elsewhere, on either side; in the second pass a float where nothing says. */
    for (const bool any : {false, true}) {
      for (Value *v : copies) {
        for (int at = 0; at < v->imm; at += 4) {
          copied_word(v->a, v->b, at, any);
          copied_word(v->b, v->a, at, any);
        }
      }
    }
    for (Value *v : copies) {
      for (Value *side : {v->a, v->b}) {
        for (int at = 0; at < v->imm; at += 4) {
          if (Slot *s = slot(side, at); in_locals(side) && (!s || s->size != 4)) {
            in_memory(side);
          }
        }
      }
    }
  }
  void copied_word(Value *to, Value *from, int at, bool any)
  {
    int offset;
    Value *a = alloca_of(to, offset);
    const Slot *other = slot(from, at);
    if (!a || a->slots == Value::IN_MEMORY || slot(to, at) || !(other || any)) {
      return;
    }
    Value place;
    place.op = Value::PtrAdd;
    place.a = a;
    place.imm = offset + at;
    Type word;
    word.id = other && other->type == I32 ? Type::I32 : Type::F32;
    word.size = 4;
    access(&place, &word);
  }

  /* Which values are needed, and which are written where they are used. */
  static void use(Value *p, const BasicBlock *by, int times = 1)
  {
    if (Value *v = base_of(p)) {
      v->uses += times;
      v->shared |= v->block != by;
    }
  }
  void count_uses()
  {
    for (auto it = order.rbegin(); it != order.rend(); ++it) {
      const BasicBlock *b = *it;
      use(b->condition, b);
      for (auto code = b->code.rbegin(); code != b->code.rend(); ++code) {
        Value *v = *code;
        if (v->op == Value::PtrAdd || (pure(v) && !v->uses)) {
          continue;
        }
        if (v->op == Value::Load || v->op == Value::Store) {
          if (!in_locals(v->a)) {
            use(v->a, b);
          }
          if (v->op == Value::Store) {
            use(v->b, b);
          }
          continue;
        }
        const bool repeated = v->op == Value::Set || v->op == Value::Copy;
        for (Value *o : {v->a, v->b, v->c}) {
          if (o && !in_locals(o)) {
            use(o, b, repeated ? 2 : 1);
          }
        }
        for (Value *arg : v->args) {
          use(arg, b);
        }
      }
    }
  }
  /* A value used once, in its own block, is written at its use when no write lies between what it reads and there. */
  void find_trees()
  {
    for (BasicBlock *b : order) {
      int epoch = 0;
      const auto operand = [&](Value *user, Value *p) {
        Value *v = base_of(p);
        if (!v || !pure(v) || v->uses != 1 || v->block != b || (v->epoch >= 0 && v->epoch != epoch)) {
          return;
        }
        v->tree = true;
        if (user && v->epoch >= 0) {
          user->epoch = v->epoch;
        }
      };
      for (Value *v : b->code) {
        if (pure(v)) {
          if (!v->uses) {
            continue;
          }
          v->epoch = v->op == Value::Load ? epoch : -1;
          operand(v, v->op == Value::Load && in_locals(v->a) ? nullptr : v->a), operand(v, v->b), operand(v, v->c);
          continue;
        }
        if (v->op == Value::PtrAdd) {
          continue;
        }
        operand(nullptr, v->op == Value::Call ? nullptr : v->a), operand(nullptr, v->b);
        for (Value *arg : v->args) {
          operand(nullptr, arg);
        }
        epoch++;
      }
      operand(nullptr, b->condition);
    }
  }

  /* Code. */
  void op(uint8_t opcode)
  {
    code.byte(opcode);
  }
  void op(uint8_t opcode, uint64_t immediate)
  {
    code.byte(opcode), code.u(immediate);
  }
  void get(int local)
  {
    op(LOCAL_GET, local);
  }
  void set(int local)
  {
    op(LOCAL_SET, local);
  }
  void i32(int v)
  {
    op(I32_CONST), code.s(v);
  }
  void f32(float v)
  {
    op(F32_CONST), code.raw(&v, sizeof(v));
  }
  void add(int v)
  {
    if (v) {
      i32(v), op(I32_ADD);
    }
  }
  void constant(uint8_t type, int64_t bits)
  {
    switch (type) {
      case I32:
        i32(int32_t(bits));
        break;
      case I64:
        op(I64_CONST), code.s(bits);
        break;
      case F32:
        op(F32_CONST), code.raw(&bits, 4);
        break;
      case F64:
        op(F64_CONST), code.raw(&bits, 8);
        break;
    }
  }
  void operand(Value *v)
  {
    switch (v->op) {
      case Value::Const:
        constant(valtype(v->type), v->imm);
        break;
      case Value::Arg:
        get(v->imm);
        break;
      case Value::Alloca:
        check(v->frame >= 0, "memory without a place");
        get(frame_local), add(v->frame);
        break;
      case Value::PtrAdd:
        if (v->a->op == Value::Alloca) {
          get(frame_local), add(v->a->frame + v->imm);
        }
        else {
          operand(v->a), add(v->imm);
        }
        break;
      default:
        if (v->tree) {
          expression(v);
        }
        else {
          read(v);
        }
    }
  }
  /* An address, as its base on the stack and the constant offset the access adds. */
  unsigned address(Value *p)
  {
    Value *base = p->op == Value::PtrAdd ? p->a : p;
    const int offset = p->op == Value::PtrAdd ? p->imm : 0;
    if (base->op == Value::Alloca) {
      get(frame_local);
      return base->frame + offset;
    }
    operand(offset < 0 ? p : base);
    return offset < 0 ? 0 : offset;
  }
  void memory(uint8_t opcode, unsigned offset)
  {
    op(opcode, 0), code.u(offset);
  }
  static uint8_t access_code(const Type *t, bool store)
  {
    switch (t->id) {
      case Type::I1:
        return store ? I32_STORE8 : I32_LOAD8_U;
      case Type::I8:
        return store ? I32_STORE8 : I32_LOAD8_S;
      case Type::I16:
        return store ? I32_STORE16 : I32_LOAD16_S;
      case Type::I64:
        return store ? I64_STORE : I64_LOAD;
      case Type::F32:
        return store ? F32_STORE : F32_LOAD;
      case Type::F64:
        return store ? F64_STORE : F64_LOAD;
      default:
        return store ? I32_STORE : I32_LOAD;
    }
  }
  void expression(Value *v)
  {
    if (v->op == Value::Load) {
      if (Slot *s = slot(v->a)) {
        get(s->local);
        return;
      }
      const unsigned offset = address(v->a);
      memory(access_code(v->type, false), offset);
      return;
    }
    operand(v->a);
    if (v->op == Value::Binary) {
      operand(v->b), op(v->code);
    }
    else if (v->op == Value::Select) {
      operand(v->b), operand(v->c), op(SELECT);
    }
    else if (v->code != PREFIXED) {
      op(v->code);
    }
    else {
      /* As x86's cvttss2si and as Clang compiles the cast: 0x80000000 out of range. */
      if (scratch < 0) {
        scratch = local(F32);
      }
      op(LOCAL_TEE, scratch), op(PREFIXED, 0);
      i32(INT32_MIN), get(scratch), op(F32_ABS), f32(2147483648.0f), op(F32_LT), op(SELECT);
    }
  }
  void statement(Value *v)
  {
    switch (v->op) {
      case Value::Store:
        if (Slot *s = slot(v->a)) {
          operand(v->b), set(s->local);
        }
        else {
          const unsigned offset = address(v->a);
          operand(v->b), memory(access_code(v->b->type, true), offset);
        }
        break;
      case Value::Set:
        fill(v);
        break;
      case Value::Copy:
        copy(v);
        break;
      case Value::Call:
      case Value::CallPtr:
        for (Value *arg : v->args) {
          operand(arg);
        }
        if (v->op == Value::Call) {
          op(CALL, static_cast<Function *>(v->a)->index);
        }
        else {
          operand(v->a), op(CALL_INDIRECT, module.signature(v->a->type->elem)), code.u(0);
          module.calls_pointers = true;
        }
        if (v->type->id != Type::Void) {
          v->uses ? keep(v) : op(DROP);
        }
        break;
      default:
        if (pure(v) && v->uses && !v->tree) {
          expression(v), keep(v);
        }
    }
  }
  void fill(Value *v)
  {
    if (int offset; in_locals(v->a)) {
      Value *a = alloca_of(v->a, offset);
      for (Slot &s : slots[a->slots]) {
        if (s.offset >= offset && s.offset < offset + v->b->imm) {
          constant(s.type, 0), set(s.local);
        }
      }
    }
    else if (is_const(v->b) && v->b->imm <= LARGEST_UNROLLED && v->imm == 0) {
      for (int at = 0, step; at < v->b->imm; at += step) {
        step = v->b->imm - at >= 8 ? 8 : v->b->imm - at >= 4 ? 4 : 1;
        const unsigned offset = address(v->a);
        constant(step == 8 ? I64 : I32, 0);
        memory(step == 8 ? I64_STORE : step == 4 ? I32_STORE : I32_STORE8, offset + at);
      }
    }
    else {
      operand(v->a), i32(v->imm), operand(v->b), op(PREFIXED, 11), code.u(0);
    }
  }
  void copy(Value *v)
  {
    if (!in_locals(v->a) && !in_locals(v->b) && (v->imm > LARGEST_UNROLLED || v->imm % 4)) {
      operand(v->a), operand(v->b), i32(v->imm), op(PREFIXED, 10), code.u(0), code.u(0);
      return;
    }
    for (int at = 0; at < v->imm; at += 4) {
      Slot *to = slot(v->a, at), *from = slot(v->b, at);
      const uint8_t type = to ? to->type : from ? from->type : uint8_t(I32);
      const unsigned offset = to ? 0 : address(v->a);
      if (from) {
        get(from->local);
        if (from->type != type) {
          op(type == F32 ? F32_REINTERPRET_I32 : I32_REINTERPRET_F32);
        }
      }
      else {
        const unsigned there = address(v->b);
        memory(type == F32 ? F32_LOAD : I32_LOAD, there + at);
      }
      to ? set(to->local) : memory(type == F32 ? F32_STORE : I32_STORE, offset + at);
    }
  }

  /* The labels a branch counts out of: a loop's start, a block's end (the block that follows it), or an if. */
  std::vector<std::pair<BasicBlock *, bool>> labels;
  void open(uint8_t opcode, BasicBlock *block)
  {
    op(opcode), op(EMPTY), labels.push_back({block, opcode == LOOP});
  }
  void close()
  {
    op(END), labels.pop_back();
  }
  static bool follows(const BasicBlock *from, const BasicBlock *to)
  {
    return to->order > from->order && to->forward < 2;
  }
  /* To a block written right here, where nothing else comes to it, or by its label. */
  void branch(BasicBlock *from, BasicBlock *to)
  {
    if (follows(from, to)) {
      tree(to);
      return;
    }
    const std::pair<BasicBlock *, bool> label(to, to->order <= from->order);
    const auto found = std::find(labels.rbegin(), labels.rend(), label);
    check(found != labels.rend(), "a branch out of reach");
    op(BR, found - labels.rbegin());
  }
  /* A block with those it dominates: each that several branches come to follows a block of its own that they leave. */
  void tree(BasicBlock *b)
  {
    while (b) {
      std::vector<BasicBlock *> joins;
      std::copy_if(b->dominated.begin(), b->dominated.end(), std::back_inserter(joins),
                   [](BasicBlock *d) { return d->forward >= 2; });
      if (b->header) {
        open(LOOP, b);
        get(iterations), i32(1), op(I32_SUB), op(LOCAL_TEE, iterations), op(I32_EQZ);
        op(IF), op(EMPTY), op(CALL, MORE_ROUNDS), set(iterations), op(END);
      }
      for (auto j = joins.rbegin(); j != joins.rend(); ++j) {
        open(BLOCK, *j);
      }
      for (Value *v : b->code) {
        statement(v);
      }
      /* What comes last goes on in this loop: a long shader is a long chain of blocks, too deep for calls. */
      BasicBlock *next = nullptr;
      if (b->end == BasicBlock::Return) {
        if (frame) {
          get(frame_local), i32(frame), op(I32_ADD), op(GLOBAL_SET, 0);
        }
        op(RETURN);
      }
      else if (b->end == BasicBlock::Conditional) {
        operand(b->condition);
        open(IF, nullptr);
        branch(b, b->to);
        op(ELSE);
        branch(b, b->otherwise);
        close();
      }
      else if (joins.empty() && !b->header && follows(b, b->to)) {
        next = b->to;
      }
      else {
        branch(b, b->to);
      }
      for (BasicBlock *j : joins) {
        close();
        if (j == joins.back() && !b->header) {
          next = j;
        }
        else {
          tree(j);
        }
      }
      if (b->header) {
        close();
      }
      b = next;
    }
  }

  Bytes write()
  {
    analyze();
    find_slots();
    count_uses();
    find_trees();
    for (auto &all : slots) {
      for (Slot &s : all) {
        s.local = local(s.type);
      }
    }
    for (Value *v : f.allocas) {
      if (v->slots < 0 && v->uses) {
        frame = (frame + v->align - 1) & -int64_t(v->align);
        v->frame = frame;
        frame += std::max<int64_t>(v->imm, 1);
      }
    }
    frame = (frame + 15) & -16;
    module.memory += frame;
    if (module.memory > MOST_MEMORY) {
      stop_guarded("its variables need " + std::to_string(module.memory >> 10) + " KB, more than the " +
                   std::to_string(MOST_MEMORY >> 10) + " KB a shader may have here");
    }
    if (frame) {
      frame_local = local(I32);
      op(GLOBAL_GET, 0), i32(frame), op(I32_SUB), op(LOCAL_TEE, frame_local), op(GLOBAL_SET, 0);
    }
    if (std::any_of(order.begin(), order.end(), [](const BasicBlock *b) { return b->header; })) {
      iterations = local(I32);
      i32(LOOP_ROUNDS), set(iterations);
    }
    const Bytes start = code;
    const size_t allocated = locals.size();
    tree(order[0]);
    counting = false;
    code = start;
    locals.resize(allocated);
    scratch = -1;
    tree(order[0]);
    /* Every path has returned. */
    op(UNREACHABLE), op(END);
    check(locals.size() < MOST_LOCALS, "it is too long");
    Bytes body, runs;
    int count = 0;
    for (size_t i = 0, next; i < locals.size(); i = next, count++) {
      next = std::find_if(locals.begin() + i, locals.end(), [&](uint8_t type) { return type != locals[i]; }) -
             locals.begin();
      runs.u(next - i), runs.byte(locals[i]);
    }
    body.u(count);
    body.append(runs);
    body.append(code);
    return body;
  }
};

/* The functions the module's functions call, as its imports, and the constants they name, as their data. */
void *gather(ModuleWriter &w)
{
  std::vector<Constant *> data;
  size_t size = 0;
  const auto place = [&](Value *p) {
    Value *o = FunctionWriter::base_of(p);
    if (Constant *c = o && o->op == Value::Const ? static_cast<Constant *>(o) : nullptr;
        c && !c->elements.empty() && !c->imm)
    {
      data.push_back(c);
      size += c->elements.size() * c->elements[0]->type->size;
      /* Its address below. */
      c->imm = size;
    }
  };
  for (Function *f : w.defined) {
    for (BasicBlock *b : f->blocks) {
      for (Value *v : b->code) {
        Function *to = v->op == Value::Call ? static_cast<Function *>(v->a) : nullptr;
        if (to && !to->defined() && to->index < 0) {
          to->index = w.imports.size();
          w.imports.push_back(to);
        }
        place(v->a), place(v->b), place(v->c);
        std::for_each(v->args.begin(), v->args.end(), place);
      }
    }
  }
  char *memory = size ? static_cast<char *>(malloc(size)) : nullptr, *at = memory;
  for (Constant *c : data) {
    c->imm = int32_t(size_t(at));
    for (const Constant *e : c->elements) {
      memcpy(at, &e->imm, e->type->size);
      at += e->type->size;
    }
  }
  return memory;
}

}  // namespace

int write_wasm_module(Module &m)
{
  ModuleWriter w;
  std::copy_if(m.order.begin(), m.order.end(), std::back_inserter(w.defined), [](Function *f) { return f->defined(); });
  /* The runtime's function that every loop calls (MORE_ROUNDS). */
  Type integer;
  integer.id = Type::I32;
  FunctionType signature;
  signature.elem = &integer;
  Function more;
  more.name = "osl_loop_rounds";
  more.signature = &signature;
  w.imports.push_back(&more);
  void *data = gather(w);
  const int count = w.defined.size();
  for (int i = 0; i < count; i++) {
    w.defined[i]->index = w.imports.size() + i;
    w.defined[i]->local = i;
  }

  Bytes functions, bodies;
  functions.u(count), bodies.u(count);
  for (Function *f : w.defined) {
    functions.u(w.signature(f->signature));
    const Bytes body = FunctionWriter(w, *f).write();
    bodies.u(body.size()), bodies.append(body);
  }

  Bytes imports, exports, types, out;
  imports.u(2 + w.calls_pointers + w.imports.size());
  const auto import = [&](const std::string &name, int kind) {
    imports.name("env"), imports.name(name), imports.byte(kind);
  };
  /* The shared memory of up to 4 GB and the stack pointer. The function table only where it is needed: an engine may keep
   * a copy of it for each instance that imports it, for good (V8 in Node 22: 2.4 MB). */
  import("memory", 2), imports.byte(3), imports.u(1), imports.u(65536);
  import("__stack_pointer", 3), imports.byte(I32), imports.byte(1);
  if (w.calls_pointers) {
    import("__indirect_function_table", 1), imports.byte(0x70), imports.byte(0), imports.u(0);
  }
  for (Function *f : w.imports) {
    import(f->name, 0), imports.u(w.signature(f->signature));
  }
  /* Its functions by their numbers, as each thread places them in its table (src/port/side-modules.js). */
  exports.u(count);
  for (Function *f : w.defined) {
    exports.name(std::to_string(f->local)), exports.byte(0), exports.u(f->index);
  }
  types.u(w.types.size()), types.append(w.type_section);
  out.raw("\0asm\1\0\0\0", 8);
  out.section(1, types), out.section(2, imports), out.section(3, functions), out.section(7, exports),
      out.section(10, bodies);
  const int base = jit_reserve(count);
  jit_install(out, data, base, count);
  return base;
}
