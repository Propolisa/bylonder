// Python's str and list methods Blender's scripts call that Transcrypt's runtime lacks (transpile.py appends this).
const __str_methods__ = {
    casefold () { return this.toLowerCase (); },
    center (width, fill = ' ') { const pad = Math.max (0, width - this.length), left = Math.floor (pad / 2); return fill.repeat (left) + this + fill.repeat (pad - left); },
    count (sub) { return sub ? this.split (sub).length - 1 : this.length + 1; },
    expandtabs (size = 8) { return this.replace (/\t/g, ' '.repeat (size)); },
    index (sub, start) { const at = this.indexOf (sub, start); if (at < 0) throw ValueError ('substring not found'); return at; },
    rindex (sub) { const at = this.lastIndexOf (sub); if (at < 0) throw ValueError ('substring not found'); return at; },
    isascii () { return /^[\x00-\x7f]*$/.test (this); },
    isidentifier () { return /^[A-Za-z_][A-Za-z0-9_]*$/.test (this); },
    isprintable () { return !/[\x00-\x1f\x7f]/.test (this); },
    istitle () { return this.length > 0 && this == this.title (); },
    ljust (width, fill = ' ') { return this.padEnd (width, fill); },
    rjust (width, fill = ' ') { return this.padStart (width, fill); },
    zfill (width) { const sign = /^[+-]/.test (this) ? this [0] : ''; return sign + this.slice (sign.length).padStart (width - sign.length, '0'); },
    partition (sep) { const at = this.indexOf (sep); return at < 0 ? [String (this), '', ''] : [this.slice (0, at), sep, this.slice (at + sep.length)]; },
    rpartition (sep) { const at = this.lastIndexOf (sep); return at < 0 ? ['', '', String (this)] : [this.slice (0, at), sep, this.slice (at + sep.length)]; },
    removeprefix (prefix) { return this.startsWith (prefix) ? this.slice (prefix.length) : String (this); },
    removesuffix (suffix) { return suffix && this.endsWith (suffix) ? this.slice (0, -suffix.length) : String (this); },
    swapcase () { return [...this].map ((c) => (c == c.toUpperCase () ? c.toLowerCase () : c.toUpperCase ())).join (''); },
    title () { return this.toLowerCase ().replace (/(^|[^A-Za-z])([a-z])/g, (m, before, c) => before + c.toUpperCase ()); },
    translate (table) { return [...this].map ((c) => { const to = table [c.charCodeAt (0)]; return to === undefined ? c : to === null ? '' : typeof to == 'number' ? String.fromCharCode (to) : to; }).join (''); },
    // str stands in for bytes: encode and decode are identities.
    encode () { return String (this); },
    decode () { return String (this); },
};
const __list_methods__ = {
    clear () { this.length = 0; },
    copy () { return this.slice (); },
    count (item) { return this.filter ((x) => __eq__ (x, item)).length; },
};
for (const [methods, prototype] of [[__str_methods__, String.prototype], [__list_methods__, Array.prototype]]) {
    for (const [key, value] of Object.entries (methods)) {
        if (!(key in prototype)) Object.defineProperty (prototype, key, { value, writable: true, configurable: true });
    }
}
// A keyword argument's Python name, for **kwargs: Transcrypt renames those that collide with JS or its runtime.
export var __pyname__ = (key) => (key == 'py_metatype' ? 'type' : key.startsWith ('py_') ? key.slice (3) : key);
// A class's __dict__: its own attributes. Transcrypt copies its bases' onto it, so those still the bases' are left out.
Object.defineProperty (Function.prototype, '__dict__', { configurable: true, get () {
    const own = dict (), bases = this.__bases__ ?? [];
    for (const key of Object.keys (this)) {
        const mine = Object.getOwnPropertyDescriptor (this, key);
        const inherited = bases.some ((base) => { const theirs = Object.getOwnPropertyDescriptor (base, key); return theirs && theirs.value === mine.value && theirs.get === mine.get; });
        if (!inherited && !['__metaclass__', '__name__', '__bases__'].includes (key)) own [key] = this [key];
    }
    return own;
} });
// A module with a module-level __getattr__ (PEP 562, bpy.ops) as its importers see it: its names, then __getattr__ (also
// for the None tree.py's stub_boundary gives a name it imports: bpy.types' registered classes), also to getattr.
globalThis.__py_module_getattr__ = (module) => new Proxy (module, {
    get: (target, key) => (typeof key != 'string' || key.startsWith ('__') || (target [key] ?? null) !== null ? target [key] : target.__getattr__ (key) ?? target [key]),
    has: (target, key) => key in target || (typeof key == 'string' && !key.startsWith ('__') && target.__getattr__ (key) != null),
});
// A class attribute's descriptor that can be assigned: a method (a getter) is replaced by the value assigned, on the
// class or the instance assigned to.
function __settable__ (attrib, descrip) {
    if (descrip.get && !descrip.set) descrip.set = function (value) { Object.defineProperty (this, attrib, { value, writable: true, configurable: true, enumerable: true }); };
    return descrip;
}
// Python's OSError (and its alias IOError), which Transcrypt's runtime lacks: the boundary's file system raises it and
// Blender's scripts catch it by name, which Transcrypt leaves global.
globalThis.OSError ??= __class__ ('OSError', [Exception], { __module__: 'builtins' });
globalThis.IOError ??= globalThis.OSError;
// Python's meaning of what Transcrypt's runtime does otherwise.
const __identical__ = (a, b) => a === b || (a !== null && typeof a == 'object' && !!__eq__ (a, b));
const __items_of__ = (iterable) => (py_typeof (iterable) == dict ? iterable.py_keys () : Array.isArray (iterable) ? iterable : Array.from (iterable));
const __is_set__ = (value) => value?.__class__ == set;
const __ordered__ = (a, b) => {
    for (let i = 0; i < Math.min (a.length, b.length); i++) {
        if (!__identical__ (a [i], b [i])) return __lt__ (a [i], b [i]) ? -1 : 1;
    }
    return a.length - b.length;
};
const __is_dict__ = (value) => value?.__class__ == dict;
const __in_set__ = (items) => {
    const plain = new Set (items), structs = items.filter ((item) => item !== null && typeof item == 'object');
    return (item) => plain.has (item) || (item !== null && typeof item == 'object' && structs.some ((other) => __identical__ (item, other)));
};
Object.assign (Array.prototype, {
    // Lists, tuples and sets by value, whatever they hold.
    __eq__ (other) {
        if (!Array.isArray (other) || this.length != other.length || __is_set__ (this) != __is_set__ (other)) return false;
        return __is_set__ (this) ? this.every (__in_set__ (other)) : this.every ((item, i) => __identical__ (item, other [i]));
    },
    __ne__ (other) { return !this.__eq__ (other); },
    __lt__ (other) { return __is_set__ (this) ? this.issubset (other) && this.length < other.length : __ordered__ (this, other) < 0; },
    __le__ (other) { return __is_set__ (this) ? this.issubset (other) : __ordered__ (this, other) <= 0; },
    __gt__ (other) { return __is_set__ (this) ? this.issuperset (other) && this.length > other.length : __ordered__ (this, other) > 0; },
    __ge__ (other) { return __is_set__ (this) ? this.issuperset (other) : __ordered__ (this, other) >= 0; },
    __contains__ (item) { return this.includes (item) || (item !== null && typeof item == 'object' && this.some ((other) => __identical__ (item, other))); },
    __mul__ (count) { const out = Array.from ({ length: Math.max (0, count) }, () => Array.from (this)).flat (); return this.__class__ == tuple ? tuple (out) : out; },
    __add__ (other) { const out = Array.from (this).concat (Array.from (other)); return this.__class__ == tuple ? tuple (out) : out; },
    __iadd__ (other) { if (this.__class__ == tuple) return this.__add__ (other); this.extend (other); return this; },
    extend (iterable) { for (const item of Array.from (__items_of__ (iterable))) this.push (item); },
    insert (index, item) { this.splice (index < 0 ? Math.max (0, this.length + index) : index, 0, item); },
    add (item) { if (!this.__contains__ (item)) this.push (item); },
    py_update (...others) { for (const other of others) for (const item of Array.from (__items_of__ (other))) this.add (item); },
    index (item) { const at = this.findIndex ((other) => __identical__ (item, other)); if (at < 0) throw ValueError (repr (item) + ' is not in list'); return at; },
    remove (item) {
        const at = this.findIndex ((other) => __identical__ (item, other));
        if (at < 0) throw __is_set__ (this) ? KeyError (repr (item)) : ValueError ('list.remove(x): x not in list');
        this.splice (at, 1);
    },
    // Sets, which Transcrypt sorts and searches as strings.
    isdisjoint (other) { return !Array.from (__items_of__ (other)).some (__in_set__ (this)); },
    issubset (other) { return this.every (__in_set__ (__items_of__ (other))); },
    issuperset (other) { return __items_of__ (other).every (__in_set__ (this)); },
    union (...others) { const out = set (this); out.py_update (...others); return out; },
    intersection (...others) { return set (others.reduce ((items, other) => items.filter (__in_set__ (__items_of__ (other))), Array.from (this))); },
    difference (...others) { return set (others.reduce ((items, other) => { const has = __in_set__ (__items_of__ (other)); return items.filter ((item) => !has (item)); }, Array.from (this))); },
    symmetric_difference (other) { const items = set (other); return this.difference (items).union (items.difference (this)); },
    difference_update (...others) { this.splice (0, this.length, ...this.difference (...others)); },
    intersection_update (...others) { this.splice (0, this.length, ...this.intersection (...others)); },
    __or__ (other) { return this.union (other); },
    __and__ (other) { return this.intersection (other); },
    __sub__ (other) { return this.difference (other); },
    __xor__ (other) { return this.symmetric_difference (other); },
});
for (const key of Object.keys (Array.prototype)) Object.defineProperty (Array.prototype, key, { enumerable: false });
globalThis.frozenset ??= (iterable) => set (iterable);

// Dicts: a key that is not a string (a struct, a tuple, a number) comes back as itself, a missing one is a KeyError, and
// dicts compare by value. The keys are kept beside the dict's properties, which are named by them as text.
const __dict_keys__ = Symbol ('keys');
const __dict_names__ = (self) => Object.keys (self).filter ((name) => !__specialattrib__ (name));
const __key_of__ = (self, name) => (self [__dict_keys__]?.has (name) ? self [__dict_keys__].get (name) : name);
// The text a key that is an object is kept under: its __hash__, a tuple's items', else its identity.
const __key_text__ = (key) => (key === null || typeof key != 'object' ? String (key) : Array.isArray (key) ? Array.from (key, __key_text__).join () : `#${globalThis.hash (key)}`);
const __dict_name__ = (self, key) => {
    const name = typeof key == 'string' ? key : __key_text__ (key);
    return Object.hasOwn (self, name) ? name : Object.hasOwn (self, 'py_' + name) ? 'py_' + name : undefined;
};
const __dict_set__ = (self, key, value) => {
    if (typeof key == 'string') {
        self [__dict_keys__]?.delete (key);
        self [key] = value;
        return;
    }
    if (!self [__dict_keys__]) Object.defineProperty (self, __dict_keys__, { value: new Map () });
    const name = __key_text__ (key);
    self [__dict_keys__].set (name, key);
    self [name] = value;
};
const __dict_update__ = (self, other) => {
    if (__is_dict__ (other)) for (const name of Object.keys (other)) __dict_set__ (self, __key_of__ (other, name), other [name]);
    else if (typeof other?.[Symbol.iterator] == 'function') for (const [key, value] of Array.from (other)) __dict_set__ (self, key, value);
    else for (const name of Object.keys (other ?? {})) if (name != '__kwargtrans__') self [name] = other [name];
};
const __dict_methods__ = {
    __contains__ (key) { return __dict_name__ (this, key) !== undefined; },
    __getitem__ (key) { const name = __dict_name__ (this, key); if (name === undefined) throw KeyError (repr (key)); return this [name]; },
    __setitem__ (key, value) { __dict_set__ (this, key, value); },
    __len__ () { return __dict_names__ (this).length; },
    __eq__ (other) { return __is_dict__ (other) && len (this) == len (other) && __dict_names__ (this).every ((name) => name in other && __identical__ (this [name], other [name])); },
    __ne__ (other) { return !this.__eq__ (other); },
    __or__ (other) { const out = this.py_copy (); __dict_update__ (out, other); return out; },
    __iter__ () { return py_iter (this.py_keys ()); },
    [Symbol.iterator] () { return this.py_keys () [Symbol.iterator] (); },
    __repr__ () { return '{' + __dict_names__ (this).map ((name) => repr (__key_of__ (this, name)) + ': ' + repr (this [name])).join (', ') + '}'; },
    py_keys () { return __dict_names__ (this).map ((name) => __key_of__ (this, name)); },
    py_values () { return __dict_names__ (this).map ((name) => this [name]); },
    py_items () { return __dict_names__ (this).map ((name) => tuple ([__key_of__ (this, name), this [name]])); },
    py_get (key, fallback = null) { const name = __dict_name__ (this, key); return name === undefined ? fallback : this [name]; },
    py_setdefault (key, value = null) { if (!this.__contains__ (key)) __dict_set__ (this, key, value); return this.__getitem__ (key); },
    py_pop (key, fallback) {
        const name = __dict_name__ (this, key);
        if (name === undefined) { if (fallback === undefined) throw KeyError (repr (key)); return fallback; }
        const value = this [name];
        delete this [name];
        return value;
    },
    py_popitem () { const item = this.py_items ().at (-1); if (!item) throw KeyError ('popitem(): dictionary is empty'); this.py_pop (item [0]); return item; },
    py_del (key) { this.py_pop (key); },
    py_clear () { for (const name of Object.keys (this)) delete this [name]; },
    py_update (...others) { for (const other of others) __dict_update__ (this, other); },
    py_copy () { const out = dict (); __dict_update__ (out, this); return out; },
};
const __dict_prototype__ = Object.create (Object.prototype, Object.fromEntries (Reflect.ownKeys (__dict_methods__).map ((name) => [name, { value: __dict_methods__ [name], writable: true, configurable: true }])));
dict = function (source) {
    const out = Object.create (__dict_prototype__);
    if (source) __dict_update__ (out, source);
    return out;
};
Object.assign (dict, { __name__: 'dict', __bases__: [object], py_fromkeys: (keys, value = null) => dict (Array.from (__items_of__ (keys), (key) => [key, value])) });
Object.defineProperty (__dict_prototype__, '__class__', { value: dict, writable: true, configurable: true });

// Tuples and sets of any iterable; sets hold tuples by value.
tuple = (iterable) => Object.assign (Array.from (iterable == null ? [] : __items_of__ (iterable)), { __class__: tuple });
Object.assign (tuple, { __name__: 'tuple', __bases__: [object] });
set = function (iterable) {
    const items = iterable == null ? [] : Array.from (new Set (__items_of__ (iterable))), out = [];
    out.__class__ = set;
    if (items.some (Array.isArray)) items.forEach ((item) => out.add (item));
    else for (const item of items) out.push (item);
    return out;
};
Object.assign (set, { __name__: 'set', __bases__: [object] });

// JS's == takes '' for 0 and '1' for 1.
__eq__ = (a, b) => (a !== null && typeof a == 'object' && '__eq__' in a ? a.__eq__ (b) : typeof a == 'string' || typeof b == 'string' ? a === b : a == b);
__ne__ = (a, b) => (a !== null && typeof a == 'object' && '__ne__' in a ? a.__ne__ (b) : typeof a == 'string' || typeof b == 'string' ? a !== b : a != b);

// Attributes: what neither the object nor its class has is an AttributeError (getattr's default apart).
const __attribute__ = (obj, name) => (name in Object (obj) ? obj [name] : 'py_' + name in Object (obj) ? obj ['py_' + name] : obj.__getattr__ ? obj [name] : undefined);
hasattr = (obj, name) => obj != null && __attribute__ (obj, name) !== undefined;
getattr = function (obj, name, fallback) {
    const value = obj == null ? undefined : __attribute__ (obj, name);
    if (value !== undefined) return value;
    if (arguments.length > 2) return fallback;
    throw AttributeError (`'${obj == null ? 'NoneType' : obj.__class__?.__name__ ?? typeof obj}' object has no attribute '${name}'`);
};

// Sequences' functions: of any iterable, by Python's comparisons and additions, in a stable order.
sum = (iterable, start = 0) => __items_of__ (iterable).reduce ((total, item) => __add__ (total, item), start);
py_reversed = (iterable) => Array.from (__items_of__ (iterable)).reverse ();
zip = (...iterables) => {
    const iterators = iterables.map ((iterable) => (iterable [Symbol.iterator] ? iterable : __items_of__ (iterable)) [Symbol.iterator] ()), out = [];
    while (iterators.length) {
        const next = iterators.map ((iterator) => iterator.next ());
        if (next.some (({ done }) => done)) break;
        out.push (tuple (next.map (({ value }) => value)));
    }
    return out;
};
const __extreme__ = (better) => (...args) => {
    const last = args.at (-1), keywords = last && typeof last == 'object' && Object.hasOwn (last, '__kwargtrans__') ? args.pop () : {};
    const items = args.length == 1 ? __items_of__ (args [0]) : args, key = keywords.key ?? ((item) => item);
    if (!items.length) {
        if ('py_default' in keywords || 'default' in keywords) return keywords.py_default ?? keywords.default ?? null;
        throw ValueError ('iterable argument is empty');
    }
    return Array.from (items).reduce ((best, item) => (better (key (item), key (best)) ? item : best));
};
max = __extreme__ (__gt__);
min = __extreme__ (__lt__);
_sort = (list, key, reverse) => {
    const by = Array.from (list, (item) => [key ? key (item) : item, item]), sign = reverse ? -1 : 1;
    by.sort (([a], [b]) => (__lt__ (a, b) ? -sign : __lt__ (b, a) ? sign : 0));
    by.forEach (([, item], i) => { list [i] = item; });
};
sorted = (iterable, keywords = {}) => { const list = Array.from (__items_of__ (iterable)); _sort (list, keywords.key, keywords.reverse); return list; };
int = function (value = 0, base) {
    if (typeof value == 'string') {
        const text = value.trim ().replaceAll ('_', ''), digits = (base ?? 10) == 10 ? text : text.replace (/^([+-]?)0[xob]/i, '$1');
        const number = /^[+-]?[0-9a-z]+$/i.test (digits) ? parseInt (digits, base || (base === 0 && /^[+-]?0x/i.test (text) ? 16 : 10)) : NaN;
        if (Number.isNaN (number) || ((base ?? 10) == 10 && !/^[+-]?\d+$/.test (digits))) throw ValueError (`invalid literal for int() with base ${base ?? 10}: ${repr (value)}`);
        return number;
    }
    return Math.trunc (value?.__int__ ? value.__int__ () : float (value));
};
Object.assign (int, { __name__: 'int', __bases__: [object] });
abs = (value) => (value?.__abs__ ? value.__abs__ () : Math.abs (value));

// Strings: strip's characters, and format specifications and conversions ('{:>14s}', '{:02x}', '{!r}').
const __trim__ = (text, chars, left, right) => {
    const drop = chars == null ? (c) => /\s/.test (c) : (c) => chars.includes (c);
    let start = 0, end = text.length;
    while (left && start < end && drop (text [start])) start++;
    while (right && end > start && drop (text [end - 1])) end--;
    return text.slice (start, end);
};
Object.assign (String.prototype, {
    strip (chars) { return __trim__ (this, chars, true, true); },
    lstrip (chars) { return __trim__ (this, chars, true, false); },
    rstrip (chars) { return __trim__ (this, chars, false, true); },
    __iter__ () { return py_iter (Array.from (this)); },
});
str.maketrans = (from, to, drop = '') => {
    const pairs = to === undefined ? from.py_items () : Array.from (from, (c, i) => [c, to [i]]);
    return dict ([...pairs, ...Array.from (drop, (c) => [c, null])].map (([key, value]) => [typeof key == 'string' ? key.codePointAt (0) : key, value]));
};
const __general__ = (value, precision) => {
    if (!Number.isFinite (value) || !value) return String (value).replace ('Infinity', 'inf').replace ('NaN', 'nan');
    const digits = precision || 1, exponent = +value.toExponential (digits - 1).split ('e') [1];
    if (exponent >= -4 && exponent < digits) return String (+value.toFixed (Math.max (0, digits - 1 - exponent)));
    const [mantissa, power] = value.toExponential (digits - 1).split ('e');
    return +mantissa + 'e' + power [0] + power.slice (1).padStart (2, '0');
};
const __format_spec__ = (value, spec) => {
    if (!spec) return str (value);
    const [, fill, align, sign, prefix, zero, width, comma, precision, kind] = /^(?:(.)?([<>=^]))?([-+ ])?(#)?(0)?(\d+)?(,)?(?:\.(\d+))?([a-zA-Z%])?$/.exec (spec) ?? [];
    const number = typeof value == 'number' || typeof value == 'boolean', digits = precision === undefined ? 6 : +precision;
    if (number && kind == 's') throw ValueError ("Unknown format code 's' for object of type 'int'");
    let text = !number || kind == 's' ? str (value) : ({
        d: () => String (Math.trunc (value)), x: () => Math.trunc (value).toString (16), X: () => Math.trunc (value).toString (16).toUpperCase (),
        b: () => Math.trunc (value).toString (2), o: () => Math.trunc (value).toString (8), c: () => String.fromCharCode (value),
        f: () => Number (value).toFixed (digits), F: () => Number (value).toFixed (digits), '%': () => (value * 100).toFixed (digits) + '%',
        e: () => Number (value).toExponential (digits).replace (/e([+-])(\d)$/, 'e$10$2'), g: () => __general__ (Number (value), digits),
    } [kind] ?? (() => (precision === undefined ? str (value) : __general__ (Number (value), digits)))) ();
    if (prefix && /[xXob]/.test (kind ?? '')) text = text.replace (/^-?/, (minus) => `${minus}0${kind}`);
    if (!number && precision !== undefined) text = text.slice (0, +precision);
    if (comma) text = text.replace (/^(-?\d+)/, (whole) => whole.replace (/\B(?=(\d{3})+$)/g, ','));
    if (number && value >= 0 && sign && sign != '-') text = sign + text;
    const missing = (+width || 0) - text.length;
    if (missing <= 0) return text;
    const pad = fill ?? (zero ? '0' : ' '), side = align ?? (zero && number ? '=' : number ? '>' : '<');
    if (side == '=') { const [{ length: at }] = /^[+-]?(?:0[xXob])?/.exec (text); return text.slice (0, at) + pad.repeat (missing) + text.slice (at); }
    const before = side == '>' ? missing : side == '^' ? Math.floor (missing / 2) : 0;
    return pad.repeat (before) + text + pad.repeat (missing - before);
};
const __format__ = (text, args) => {
    const last = args.at (-1), keywords = last && typeof last == 'object' && Object.hasOwn (last, '__kwargtrans__') ? last : {};
    let next = 0;
    const field = (path) => {
        const [, name, rest] = /^([^.[]*)(.*)$/.exec (path);
        let value = name === '' ? args [next++] : /^\d+$/.test (name) ? args [+name] : keywords [name] ?? keywords ['py_' + name];
        for (const [, attribute, item] of rest.matchAll (/\.(\w+)|\[([^\]]*)\]/g)) value = attribute ? getattr (value, attribute) : __getitem__ (value, /^\d+$/.test (item) ? +item : item);
        return value;
    };
    return text.replace (/\{\{|\}\}|\{([^{}:!]*)(?:!([rsa]))?(?::((?:[^{}]|\{[^{}]*\})*))?\}/g, (match, path, conversion, spec) => {
        if (path === undefined) return match [0];
        const value = field (path), form = spec?.replace (/\{([^{}]*)\}/g, (inner, name) => str (field (name)));
        return __format_spec__ (conversion ? (conversion == 's' ? str (value) : repr (value)) : value, form);
    });
};
Object.defineProperty (String.prototype, 'format', { value (...args) { return __format__ (String (this), args); }, configurable: true, writable: true });
Object.defineProperty (String.prototype, '__mod__', { value (args) {
    const values = args?.__class__ == tuple ? Array.from (args) : [args];
    return this.replace (/%(?:\((\w+)\))?([-+ 0]*)(\d+)?(?:\.(\d+))?([sdrfgxXeiu%])/g, (match, key, flags, width, precision, kind) => {
        if (kind == '%') return '%';
        const value = key ? args [key] : values.shift (), left = flags.includes ('-') ? '<' : /[sr]/.test (kind) ? '>' : '';
        const spec = left + flags.replace (/-/g, '') + (width ?? '') + (precision === undefined ? '' : '.' + precision);
        return kind == 'r' ? __format_spec__ (repr (value), spec) : __format_spec__ (kind == 's' ? str (value) : value, spec + (/[iu]/.test (kind) ? 'd' : kind == 's' ? '' : kind));
    });
} });

__idiv__ = (a, b) => __truediv__ (a, b);
const __number_mod__ = __mod__;
__mod__ = (a, b) => (typeof a == 'string' ? a.__mod__ (b) : __number_mod__ (a, b));

// The exceptions and functions of Python's builtins Transcrypt's runtime lacks, as globals every module sees.
for (const [name, base] of [['ImportError', 'Exception'], ['ModuleNotFoundError', 'ImportError'], ['RuntimeError', 'Exception'], ['RecursionError', 'RuntimeError'], ['FileNotFoundError', 'OSError'],
    ['FileExistsError', 'OSError'], ['PermissionError', 'OSError'], ['IsADirectoryError', 'OSError'], ['NameError', 'Exception'], ['ArithmeticError', 'Exception'],
    ['ZeroDivisionError', 'ArithmeticError'], ['UnicodeError', 'ValueError'], ['UnicodeDecodeError', 'UnicodeError'], ['ResourceWarning', 'Warning'], ['SystemExit', 'BaseException'], ['KeyboardInterrupt', 'BaseException']]) {
    globalThis [name] ??= __class__ (name, [{ Exception, ValueError, Warning, BaseException } [base] ?? globalThis [base]], { __module__: 'builtins' });
}
const __ids__ = new WeakMap ();
let __last_id__ = 0;
const id = globalThis.id ??= (value) => { if (!__ids__.has (value)) __ids__.set (value, ++__last_id__); return __ids__.get (value); };
globalThis.hash ??= (value) => (value?.__hash__ ? value.__hash__ () : value !== null && typeof value == 'object' && !Array.isArray (value) ? id (value)
    : Array.from (repr (value)).reduce ((sum, c) => (sum * 31 + c.charCodeAt (0)) | 0, 7));
globalThis.slice ??= (...args) => (args.length == 1 ? [null, args [0], null] : [args [0], args [1], args [2] ?? null]);

// What JS throws where Python raises: an attribute of None (or one a value lacks, called) is an AttributeError, too deep
// a recursion a RecursionError, text that is not JSON a ValueError, so the except clauses of Blender's scripts hold.
const JS_ATTRIBUTE = [/(?:null|undefined) \((?:reading|setting) '([^']*)'\)/, /can't access property "([^"]*)"/, /evaluating '[^']*\.(\w+)'/];
export const __pyexcept__ = (error) => (globalThis.__py_caught__ = __raised__ (error));
function __raised__ (error) {
    if (!(error instanceof Error)) return error;
    const raised = (type, message) => Object.assign (type (message), { stack: error.stack });
    if (error instanceof TypeError) {
        const [, name] = JS_ATTRIBUTE.map ((pattern) => pattern.exec (error.message)).find (Boolean) ?? [];
        if (name == 'apply') return raised (AttributeError, 'object has no such attribute to call');
        if (name !== undefined || /null|undefined/.test (error.message)) return raised (AttributeError, name === undefined ? error.message : `'NoneType' object has no attribute '${name.replace (/^py_metatype$/, 'type').replace (/^py_/, '')}'`);
        return raised (py_TypeError, error.message);
    }
    if (error instanceof RangeError && /call stack|recursion/i.test (error.message)) return raised (globalThis.RecursionError, 'maximum recursion depth exceeded');
    if (error instanceof ReferenceError) return raised (globalThis.NameError, error.message);
    if (error instanceof SyntaxError) return raised (ValueError, error.message);
    return error;
}
