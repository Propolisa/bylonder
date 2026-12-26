#include "jit.h"
#include "guard.h"
#include "host.h"

#include <OSL/export.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <map>
#include <mutex>
#include <shared_mutex>

/* A module as the threads read it (src/port/side-modules.js); `serial` tells it from others that had its place, 0 when
 * the place is free. */
struct Installed {
  uint8_t *bytes;
  int size, base, count, serial;
};
static std::vector<Installed> installed;
static std::vector<void *> data_of;
/* The function table's free ranges that modules had, base to count. */
static std::map<int, int> free_ranges;
static std::shared_mutex mutex;
std::atomic<int> jit_generation;
constinit thread_local int jit_seen = 0;

extern "C" {
__attribute__((import_module("env"), import_name("jit_sync"))) void jit_sync_modules(const Installed *modules,
                                                                                     int count);
__attribute__((import_module("env"), import_name("jit_valid"))) bool jit_valid(const uint8_t *bytes, int size);
__attribute__((import_module("env"), import_name("side_table_reserve"))) int side_table_reserve(int count, int least);

}

/* What the loops of one run of a shader come to: far more than one that ends does. */
constexpr int64_t MOST_ROUNDS = 1 << 24, MOST_NS = 5000000000;
constexpr size_t MOST_PAGES = 2048, ALL_PAGES = 65536;
static thread_local struct {
  int64_t rounds, since;
  size_t pages;
} loops;
const char *const CANCELLED = "cancelled";

void loops_start()
{
  loops.rounds = 0;
}

static int64_t now()
{
  timespec time;
  clock_gettime(CLOCK_MONOTONIC, &time);
  return time.tv_sec * 1000000000ll + time.tv_nsec;
}

/* More rounds for a shader's loop. One that makes strings or closures may fill the memory before its time is up. */
OSL_DLL_EXPORT extern "C" int osl_loop_rounds()
{
  const size_t pages = __builtin_wasm_memory_size(0);
  if (!loops.rounds) {
    loops.since = now();
    loops.pages = pages;
  }
  loops.rounds += LOOP_ROUNDS;
  if (ccl::osl_cancelled()) {
    stop_guarded(CANCELLED);
  }
  if (loops.rounds > MOST_ROUNDS || now() - loops.since > MOST_NS) {
    stop_guarded("a loop does not end");
  }
  if (pages - loops.pages > std::min(MOST_PAGES, (ALL_PAGES - loops.pages) / 2)) {
    stop_guarded("a loop fills the memory");
  }
  return LOOP_ROUNDS;
}

int jit_reserve(int count)
{
  std::unique_lock lock(mutex);
  for (auto range = free_ranges.begin(); range != free_ranges.end(); ++range) {
    if (const auto [base, room] = *range; room >= count) {
      free_ranges.erase(range);
      if (room > count) {
        free_ranges[base + count] = room - count;
      }
      return base;
    }
  }
  return side_table_reserve(count, 0);
}

static void release(int base, int count)
{
  auto after = free_ranges.lower_bound(base);
  if (after != free_ranges.end() && after->first == base + count) {
    count += after->second;
    after = free_ranges.erase(after);
  }
  if (after != free_ranges.begin()) {
    if (auto before = std::prev(after); before->first + before->second == base) {
      before->second += count;
      return;
    }
  }
  free_ranges[base] = count;
}

void jit_install(const std::vector<uint8_t> &bytes, void *data, int base, int count)
{
  const bool valid = jit_valid(bytes.data(), bytes.size());
  std::unique_lock lock(mutex);
  if (!valid) {
    free(data);
    release(base, count);
    lock.unlock();
    stop_guarded("the browser does not take its code");
  }
  size_t at = 0;
  while (at < installed.size() && installed[at].serial) {
    at++;
  }
  if (at == installed.size()) {
    installed.emplace_back();
    data_of.emplace_back();
  }
  uint8_t *copy = static_cast<uint8_t *>(malloc(bytes.size()));
  memcpy(copy, bytes.data(), bytes.size());
  data_of[at] = data;
  installed[at] = {copy, int(bytes.size()), base, count, jit_generation.load() + 1};
  jit_generation.fetch_add(1, std::memory_order_release);
}

void jit_remove(void *function)
{
  std::unique_lock lock(mutex);
  for (size_t i = 0; i < installed.size(); i++) {
    const int place = int(size_t(function)) - installed[i].base;
    if (installed[i].serial && place >= 0 && place < installed[i].count) {
      free(installed[i].bytes);
      free(data_of[i]);
      release(installed[i].base, installed[i].count);
      installed[i] = {};
      jit_generation.fetch_add(1, std::memory_order_release);
    }
  }
}

void jit_sync()
{
  std::shared_lock lock(mutex);
  jit_seen = jit_generation.load();
  jit_sync_modules(installed.data(), installed.size());
}

/* The modules there are, for the tests. */
OSL_DLL_EXPORT extern "C" int osl_jit_modules()
{
  std::shared_lock lock(mutex);
  int count = 0;
  for (const Installed &module : installed) {
    count += module.serial != 0;
  }
  return count;
}
