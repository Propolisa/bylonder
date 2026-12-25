// Blender's mathutils for its transpiled scripts (tools/blender-ui/mathutils): the values RNA's arrays give them and
// they calculate with. Each is a JS array of its numbers, a matrix's column by column as Blender keeps it, with
// Python's operators and mathutils' methods; rotations, inverses and geometry are Blender's (mathutils-api.cc).
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { tuple, object, ValueError, IndexError, py_TypeError } from '../bl_py/org.transcrypt.__runtime__.js';

const { exports: x } = blenderModule;
const block = () => new Float32Array(x.memory.buffer, x.mathutils_values() >>> 0, 32);
// A function of the module on numbers: `count` of what it leaves, or null when it finds nothing.
function calculate(name, numbers, count, ...args) {
  block().set(numbers);
  return x[name](...args) === 0 ? null : Array.from(block().subarray(0, count));
}

const EULER_ORDERS = ['', 'XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'];
export const isEulerOrder = (order) => EULER_ORDERS.indexOf(order) > 0;
// What a value is part of and is written back to: a row of a matrix, a matrix or vector of RNA's.
const OWNER = Symbol('owner');
export const own = (value, write) => { value[OWNER] = write; return value; };

const at = (index, size) => {
  const i = index < 0 ? size + index : index;
  if (i < 0 || i >= size) throw IndexError('index out of range');
  return i;
};
const span = ([start, stop], size) => {
  const bound = (value, otherwise) => (value == null ? otherwise : Math.min(size, value < 0 ? Math.max(0, size + value) : value));
  return [bound(start, 0), bound(stop, size)];
};
const numbersOf = (iterable) => Array.from(iterable, Number);

class Numbers extends Array {
  static get [Symbol.species]() { return Array; }
  static of(numbers) {
    const value = new this();
    for (const number of numbers) value.push(Math.fround(number));
    return value;
  }
  // The same kind of value with other numbers.
  like(numbers) { return this.constructor.of(numbers); }
  assign(numbers) {
    numbers.forEach((number, i) => { this[i] = Math.fround(number); });
    this[OWNER]?.(this);
  }
  put(index, number) {
    this[index] = Math.fround(number);
    this[OWNER]?.(this, index);
  }
  __len__() { return this.length; }
  __getitem__(key) { return Array.isArray(key) ? tuple(Array.prototype.slice.call(this, ...span(key, this.length))) : this[at(key, this.length)]; }
  __setitem__(key, value) {
    if (Array.isArray(key)) this.assign(Array.from(this).toSpliced(span(key, this.length)[0], value.length ?? value.__len__(), ...numbersOf(value)));
    else this.put(at(key, this.length), value);
  }
  __eq__(other) { return other?.length === this.length && this.every((number, i) => number === other[i]); }
  __ne__(other) { return !this.__eq__(other); }
  // += changes the value itself, over the list's.
  __iadd__(other) { this.assign(this.__add__(other)); return this; }
  __neg__() { return this.like(this.map((number) => -number)); }
  __repr__() { return `${this.__class__.__name__}((${Array.from(this, (number) => +number.toPrecision(6)).join(', ')}))`; }
  __str__() { return this.__repr__(); }
  py_copy() { return this.like(this); }
  freeze() { return this; }
  zero() { this.assign(this.map(() => 0)); }
  negate() { this.assign(this.map((number) => -number)); }
}

// What rotates (mathutils_any_to_rotmat): an Euler, a Quaternion of any length or a Matrix.
const rotationMatrix = (value) => (value instanceof MatrixValue ? value.resized(3) : (value instanceof QuaternionValue ? value.normalized() : value).to_matrix());

const dot = (a, b) => a.reduce((sum, number, i) => sum + number * b[i], 0);
const elementwise = (a, b, fn) => {
  if (!Array.isArray(b) || a.length !== b.length) throw py_TypeError('Vector: the operands must have the same dimensions');
  return a.like(a.map((number, i) => fn(number, b[i])));
};
class VectorValue extends Numbers {
  get py_length() { return Math.hypot(...this); }
  set py_length(length) { const { py_length: now } = this; if (now) this.assign(this.map((number) => (number * length) / now)); }
  get magnitude() { return this.py_length; }
  get length_squared() { return dot(this, this); }
  __add__(other) { return elementwise(this, other, (a, b) => a + b); }
  __radd__(other) { return elementwise(this, other, (a, b) => a + b); }
  __sub__(other) { return elementwise(this, other, (a, b) => a - b); }
  __mul__(other) { return typeof other === 'number' ? this.like(this.map((number) => number * other)) : elementwise(this, other, (a, b) => a * b); }
  __rmul__(other) { return this.__mul__(other); }
  __truediv__(other) { return this.like(this.map((number) => number / other)); }
  __matmul__(other) { return other instanceof MatrixValue ? this.like(other.turned().apply(this)) : dot(this, other); }
  dot(other) { return dot(this, other); }
  cross([bx, by, bz]) {
    const [ax, ay, az] = this;
    return bz === undefined ? ax * by - ay * bx : this.like([ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]);
  }
  // A 4D vector's w is left as it is.
  normalized() { const length = Math.hypot(...this.slice(0, 3)); return this.like(this.map((number, i) => (i === 3 ? number : length ? number / length : 0))); }
  normalize() { this.assign(this.normalized()); }
  lerp(other, factor) { return this.like(this.map((number, i) => number + (other[i] - number) * factor)); }
  angle(other, fallback) {
    if (!this.py_length || !VectorValue.of(other).py_length) {
      if (fallback !== undefined) return fallback;
      throw ValueError('Vector.angle(other): zero length vectors have no valid angle');
    }
    return Math.acos(Math.max(-1, Math.min(1, dot(this.normalized(), VectorValue.of(other).normalized()))));
  }
  rotation_difference(other) { return QuaternionValue.of(calculate('mathutils_rotation_difference', [...this, ...other], 4)); }
  rotate(rotation) { this.assign(rotationMatrix(rotation).apply(this)); }
  to_tuple(precision) { return tuple(precision === undefined ? this : this.map((number) => +number.toFixed(precision))); }
  resized(size) { return this.like(Array.from({ length: size }, (_, i) => this[i] ?? (i === 3 ? 1 : 0))); }
  resize(size) { this.push(...this.resized(size).slice(this.length)); this.length = size; }
  resize_2d() { this.resize(2); }
  resize_3d() { this.resize(3); }
  resize_4d() { this.resize(4); }
  to_2d() { return this.resized(2); }
  to_3d() { return this.resized(3); }
  to_4d() { return this.resized(4); }
}

class ColorValue extends VectorValue {}

class EulerValue extends Numbers {
  order = 'XYZ';
  like(numbers) { return Object.assign(super.like(numbers), { order: this.order }); }
  to_matrix() { return MatrixValue.of(calculate('mathutils_euler_to_matrix', this, 9, EULER_ORDERS.indexOf(this.order))); }
  to_quaternion() { return this.to_matrix().to_quaternion(); }
  rotate(rotation) { this.assign(rotationMatrix(rotation).__matmul__(this.to_matrix()).to_euler(this.order, this)); }
  rotate_axis(axis, angle) { this.assign(calculate('mathutils_euler_rotate_axis', [...this, angle], 3, EULER_ORDERS.indexOf(this.order), axis.charCodeAt(0))); }
}

class QuaternionValue extends Numbers {
  get magnitude() { return Math.hypot(...this); }
  get angle() { return this.to_axis_angle()[1]; }
  get axis() { return this.to_axis_angle()[0]; }
  __mul__(other) { return this.like(this.map((number) => number * other)); }
  __rmul__(other) { return this.__mul__(other); }
  __matmul__(other) {
    if (!(other instanceof QuaternionValue)) return VectorValue.of(calculate('mathutils_quaternion_rotate_vector', [...this, ...other], 3));
    const [aw, ax, ay, az] = this, [bw, bx, by, bz] = other;
    return this.like([aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw]);
  }
  dot(other) { return dot(this, other); }
  identity() { this.assign([1, 0, 0, 0]); }
  conjugated() { const [w, ...axis] = this; return this.like([w, ...axis.map((number) => -number)]); }
  inverted() { const length = dot(this, this); return length ? this.conjugated().__mul__(1 / length) : this.py_copy(); }
  invert() { this.assign(this.inverted()); }
  normalized() { const { magnitude } = this; return this.like(magnitude ? this.map((number) => number / magnitude) : [0, 1, 0, 0]); }
  normalize() { this.assign(this.normalized()); }
  make_compatible(other) { this.assign(calculate('mathutils_quaternion_make_compatible', [...this, ...other], 4)); }
  rotate(rotation) { this.assign(rotationMatrix(rotation).__matmul__(this.normalized().to_matrix()).to_quaternion().__mul__(this.magnitude)); }
  rotation_difference(other) { return this.like(this.conjugated().map((number) => number * (1 / dot(this, this)))).__matmul__(other); }
  to_matrix() { return MatrixValue.of(calculate('mathutils_quaternion_to_matrix', this, 9)); }
  to_euler(order, compatible) { return this.normalized().to_matrix().to_euler(order, compatible); }
  to_axis_angle() { const [ax, ay, az, angle] = calculate('mathutils_quaternion_to_axis_angle', this, 4); return tuple([VectorValue.of(ax || ay || az ? [ax, ay, az] : [1, 0, 0]), angle]); }
}

// A matrix of `rows` by `columns`, square unless made otherwise.
class MatrixValue extends Numbers {
  static sized(numbers, rows = Math.sqrt(numbers.length)) { return Object.defineProperty(this.of(numbers), 'rows', { value: rows, writable: true }); }
  static of(numbers) { const value = super.of(numbers); return Object.defineProperty(value, 'rows', { value: Math.sqrt(value.length), writable: true }); }
  like(numbers) { return MatrixValue.sized(numbers, this.rows); }
  get columns() { return this.length / this.rows; }
  line(indices) {
    return own(VectorValue.of(indices.map((i) => this[i])), (line) => { const numbers = Array.from(this); indices.forEach((i, k) => { numbers[i] = line[k]; }); this.assign(numbers); });
  }
  rowAt(row) { return this.line(Array.from({ length: this.columns }, (_, column) => column * this.rows + row)); }
  columnAt(column) { return this.line(Array.from({ length: this.rows }, (_, row) => column * this.rows + row)); }
  get row() { return Array.from({ length: this.rows }, (_, i) => this.rowAt(i)); }
  get col() { return Array.from({ length: this.columns }, (_, i) => this.columnAt(i)); }
  __len__() { return this.rows; }
  __getitem__(key) { return Array.isArray(key) ? tuple(this.row.slice(...span(key, this.rows))) : this.rowAt(at(key, this.rows)); }
  __setitem__(key, value) {
    if (Array.isArray(key)) Array.from(value).forEach((line, i) => this.rowAt(span(key, this.rows)[0] + i).assign(numbersOf(line)));
    else this.rowAt(at(key, this.rows)).assign(numbersOf(value));
  }
  __repr__() { return `Matrix((${this.row.map((row) => row.__repr__().slice('Vector('.length, -1)).join(',\n        ')}))`; }
  apply(vector) {
    const { rows, columns } = this, point = vector.length === 3 && columns === 4 ? [...vector, 1] : vector;
    if (point.length !== columns) throw ValueError('Matrix multiplication: len(matrix.col) and len(vector) must be the same, except for 4x4 matrix * 3D vector.');
    return Array.from({ length: vector.length === 3 && columns === 4 ? 3 : rows }, (_, row) => { let sum = 0; for (let column = 0; column < columns; column++) sum += this[column * rows + row] * point[column]; return sum; });
  }
  __matmul__(other) {
    if (!(other instanceof MatrixValue)) return other instanceof VectorValue ? other.like(this.apply(other)) : VectorValue.of(this.apply(other));
    if (this.columns !== other.rows) throw ValueError('matrix1 * matrix2: matrix1 number of columns and the matrix2 number of rows must be the same');
    return MatrixValue.sized(other.col.flatMap((column) => Array.from({ length: this.rows }, (_, row) => { let sum = 0; for (let i = 0; i < this.columns; i++) sum += this[i * this.rows + row] * column[i]; return sum; })), this.rows);
  }
  __mul__(other) { return this.like(this.map((number, i) => number * (typeof other === 'number' ? other : other[i]))); }
  __rmul__(other) { return this.__mul__(other); }
  __add__(other) { return this.like(this.map((number, i) => number + other[i])); }
  __sub__(other) { return this.like(this.map((number, i) => number - other[i])); }
  resized(size) { return MatrixValue.of(Array.from({ length: size * size }, (_, i) => { const row = i % size, column = Math.floor(i / size); return row < this.rows && column < this.columns ? this[column * this.rows + row] : Number(row === column); })); }
  to_2x2() { return this.resized(2); }
  to_3x3() { return this.resized(3); }
  to_4x4() { return this.resized(4); }
  resize_4x4() { const { rows } = this; if (rows !== 4) { this.push(...Array(16 - this.length).fill(0)); const out = MatrixValue.sized(this.slice(0, rows * rows), rows).resized(4); this.rows = 4; this.assign(out); } }
  identity() { this.assign(Matrix.Identity(this.rows)); }
  square(name) { if (this.rows !== this.columns) throw ValueError(`Matrix.${name}(): only square matrices are supported`); }
  turned() { return MatrixValue.sized(Array.from({ length: this.length }, (_, i) => this[(i % this.columns) * this.rows + Math.floor(i / this.columns)]), this.columns); }
  transposed() { this.square('transpose'); return this.turned(); }
  transpose() { this.assign(this.transposed()); }
  inverse() { this.square('invert'); const out = calculate('mathutils_invert', this.resized(4), 16); return out && MatrixValue.of(out).resized(this.rows); }
  inverted(fallback) {
    const inverse = this.inverse() ?? fallback;
    if (inverse == null) throw ValueError('Matrix.invert(ed): matrix does not have an inverse');
    return inverse;
  }
  invert(fallback) { this.assign(this.inverted(fallback)); }
  // Of a singular matrix, the inverse of it with a little on its diagonal (matrix_invert_safe_internal), else the identity.
  inverted_safe() { return this.inverse() ?? this.like(this.map((number, i) => number + (i % (this.rows + 1) ? 0 : 1e-8))).inverse() ?? Matrix.Identity(this.rows); }
  invert_safe() { this.assign(this.inverted_safe()); }
  determinant() { const { rows: n } = this; const of = (m) => (m.length === 1 ? m[0][0] : m[0].reduce((sum, number, i) => sum + (i % 2 ? -1 : 1) * number * of(m.slice(1).map((row) => row.filter((_, k) => k !== i))), 0)); return of(Array.from({ length: n }, (_, i) => Array.from(this.rowAt(i)))); }
  normalized() {
    return this.like(this.col.flatMap((column, i) => {
      const length = Math.hypot(...column.slice(0, 3));
      return i < 3 && length ? column.map((number) => number / length) : column;
    }));
  }
  normalize() { this.assign(this.normalized()); }
  to_quaternion() { return QuaternionValue.of(calculate('mathutils_matrix_to_quaternion', this.resized(3), 4)); }
  to_euler(order = 'XYZ', compatible = null) {
    return Object.assign(EulerValue.of(calculate('mathutils_matrix_to_euler', [...this.resized(3), ...(compatible ?? [])], 3, EULER_ORDERS.indexOf(order), !!compatible)), { order });
  }
  get translation() { return own(VectorValue.of(this.slice(12, 15)), (value) => { this.translation = value; }); }
  set translation(value) { this.assign(Array.from(this).toSpliced(12, 3, ...numbersOf(value))); }
  to_translation() { return this.translation.py_copy(); }
  to_scale() { return this.resized(4).decompose()[2]; }
  get median_scale() { return this.resized(3).__matmul__(VectorValue.of([1, 1, 1].map(() => 1 / Math.sqrt(3)))).py_length; }
  get is_negative() { return this.resized(3).determinant() < 0; }
  decompose() { const out = calculate('mathutils_decompose', this, 10); return tuple([VectorValue.of(out.slice(0, 3)), QuaternionValue.of(out.slice(3, 7)), VectorValue.of(out.slice(7))]); }
}

const LETTERS = [[VectorValue, 'xyzw'], [EulerValue, 'xyz'], [QuaternionValue, 'wxyz'], [ColorValue, 'rgb']];
for (const [kind, letters] of LETTERS) {
  [...letters].forEach((letter, i) => Object.defineProperty(kind.prototype, letter, {
    get() { return this[i]; }, set(value) { this.put(i, value); }, configurable: true,
  }));
}
// Vector.xy and the other swizzles Blender's scripts read and assign.
for (const pair of ['xy', 'xz', 'yz', 'zx', 'xyz']) {
  const indices = [...pair].map((letter) => 'xyzw'.indexOf(letter));
  Object.defineProperty(VectorValue.prototype, pair, {
    get() { return this.like(indices.map((i) => this[i])); },
    set(value) { const numbers = Array.from(this); indices.forEach((i, k) => { numbers[i] = value[k]; }); this.assign(numbers); }, configurable: true,
  });
}

// ---- The classes as Python calls them.
const python = (name, kind, make) => {
  const cls = Object.assign((...args) => make(...args), { __bases__: [object], __class__: { __name__: 'type' } });
  Object.defineProperty(cls, 'name', { value: name });
  cls.__name__ = name;
  Object.defineProperty(kind.prototype, '__class__', { value: cls, writable: true, configurable: true });
  return cls;
};
export const Vector = python('Vector', VectorValue, (numbers = [0, 0, 0]) => VectorValue.of(numbers));
Vector.Fill = (size, value = 0) => VectorValue.of(Array(size).fill(value));
export const Color = python('Color', ColorValue, (numbers = [0, 0, 0]) => ColorValue.of(numbers));
export const Euler = python('Euler', EulerValue, (numbers = [0, 0, 0], order = 'XYZ') => Object.assign(EulerValue.of(numbers), { order }));
export const Quaternion = python('Quaternion', QuaternionValue, (value = [1, 0, 0, 0], angle) => (
  angle === undefined ? QuaternionValue.of(value) : QuaternionValue.of(calculate('mathutils_axis_angle_to_quaternion', [...VectorValue.of(value).normalized(), angle], 4))));
export const Matrix = python('Matrix', MatrixValue, (rows) => {
  if (rows === undefined) return Matrix.Identity(4);
  if (rows instanceof MatrixValue) return rows.py_copy();
  const lines = Array.from(rows, numbersOf);
  return MatrixValue.sized(lines[0].flatMap((_, column) => lines.map((line) => line[column])), lines.length);
});
const AXES = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
Object.assign(Matrix, {
  Identity: (size) => MatrixValue.of(Array.from({ length: size * size }, (_, i) => Number(i % (size + 1) === 0))),
  Translation: (vector) => { const matrix = Matrix.Identity(4); matrix.translation = vector.slice(0, 3); return matrix; },
  Rotation(angle, size, axis) {
    if (size === 2) return MatrixValue.of([Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle)]);
    return Quaternion(AXES[axis] ?? axis, angle).to_matrix().resized(size);
  },
  Diagonal: (vector) => MatrixValue.of(vector.flatMap((number, i) => vector.map((_, k) => (i === k ? number : 0)))),
  Scale(factor, size, axis) {
    const direction = axis?.map((number) => number / Math.hypot(...axis));
    return MatrixValue.of(Array.from({ length: size * size }, (_, i) => {
      const row = i % size, column = Math.floor(i / size), one = Number(row === column);
      if (row === 3 || column === 3) return one;
      return direction ? one + (factor - 1) * direction[row] * direction[column] : one * factor;
    }));
  },
  LocRotScale(location, rotation, scale) {
    const matrix = (rotation == null ? Matrix.Identity(3) : rotation instanceof MatrixValue ? rotation : rotation.to_matrix()).resized(4);
    const [sx, sy, sz] = scale ?? [1, 1, 1], scaled = matrix.map((number, i) => number * [sx, sy, sz, 1][Math.floor(i / 4)]);
    return MatrixValue.of(scaled.toSpliced(12, 3, ...(location ?? [0, 0, 0])));
  },
});

// ---- mathutils.geometry, what Blender's scripts import of it.
export const barycentric_transform = (point, ...corners) => VectorValue.of(calculate('mathutils_barycentric_transform', [...point, ...corners.flatMap((corner) => [...corner])], 3));
export function intersect_line_plane(from, to, point, normal) {
  const found = calculate('mathutils_intersect_line_plane', [from, to, point, normal].flatMap((vector) => [...vector]), 3);
  return found && VectorValue.of(found);
}
export function intersect_point_line(point, from, to) {
  const start = VectorValue.of(from), line = VectorValue.of(to).__sub__(start), factor = VectorValue.of(point).__sub__(start).dot(line) / (line.length_squared || 1);
  return tuple([start.__add__(line.__mul__(factor)), factor]);
}
/** Places boxes, [x, y, width, height] and what else each holds, in themselves; the width and height they fill. */
export function box_pack_2d(boxes) {
  const pointer = x.malloc(16 * boxes.length);
  const floats = () => new Float32Array(x.memory.buffer, pointer >>> 0, 4 * boxes.length);
  boxes.forEach((box, i) => floats().set(box.slice(0, 4), 4 * i));
  x.mathutils_box_pack_2d(pointer, boxes.length);
  boxes.forEach((box, i) => { [box[0], box[1]] = floats().subarray(4 * i); });
  x.free(pointer);
  return tuple(block().subarray(0, 2));
}

// ---- RNA's float arrays as mathutils values (pyrna_math_object_from_array), by the property's subtype.
const VECTORS = new Set([21, 22, 23, 24, 29, 31]), COLORS = new Set([20, 30]);
export function fromRNA(numbers, subtype, order) {
  const { length } = numbers, kind = subtype & 0xffff;
  if (kind === 25 && (length === 16 || length === 9)) return MatrixValue.of(numbers);
  if ((kind === 26 || kind === 27) && length === 3) return Euler(numbers, order?.() ?? 'XYZ');
  if ((kind === 26 || kind === 27) && length === 4) return QuaternionValue.of(numbers);
  if (COLORS.has(kind) && length === 3) return ColorValue.of(numbers);
  if (VECTORS.has(kind) && length >= 2 && length <= 4) return VectorValue.of(numbers);
  return null;
}
export const isMatrix = (value) => value instanceof MatrixValue;
export const isMath = (value) => value instanceof Numbers;
