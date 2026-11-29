kernel void k(global int *p, global float *q) {
  int i = 0, s = 0;
  float f = 0.0f, g = 1.0f;
  do {
    s += p[i];
    f += q[i];
    g *= q[i + 8];
    i++;
  } while (s < 100 && i < 8);
  p[0] = s;
  p[1] = i;
  q[0] = f;
  q[1] = g;
}
