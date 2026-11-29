kernel void b(global uint *p, int i) { uint o = p[i]; atomic_cmpxchg(&p[i], o, o + 1); }
