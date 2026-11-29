/* What Embree calls that WASI's emulated mmap does not have: madvise, a hint (huge pages) with nothing to do here. */
#include <stddef.h>

int madvise(void *addr, size_t length, int advice)
{
  (void)addr;
  (void)length;
  (void)advice;
  return 0;
}
