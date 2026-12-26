/* Open Image Denoise's trained weights, each read when a filter first needs it, by the name of its file
 * (weights/<name>.tza), which the page fetches then (src/render/oidn.js): on the desktop all 45 MB are in the library. */
#include "core/exception.h"
#include "core/data.h"
#include "core/module.h"

#include <chrono>
#include <condition_variable>
#include <fcntl.h>
#include <map>
#include <mutex>
#include <unistd.h>
#include <vector>

#include "../errno-location.h"

OIDN_NAMESPACE_BEGIN

/* The file's bytes, none where it cannot be read. While the page fetches it opening it says EAGAIN: it is asked for again
 * until `cancelled` says not to; without `cancelled` it is opened as one that does not wait, and `fetching` says so. */
static std::vector<char> readFile(const std::string &path, const std::function<bool()> &cancelled, bool &fetching)
{
  int file = -1;
  while (!(cancelled && cancelled()) && (file = open(path.c_str(), O_RDONLY | (cancelled ? 0 : O_NONBLOCK))) < 0) {
    if (errno != EAGAIN || !cancelled) {
      fetching = errno == EAGAIN;
      return {};
    }
    std::mutex mutex;
    std::unique_lock<std::mutex> lock(mutex);
    std::condition_variable().wait_for(lock, std::chrono::milliseconds(20));
  }
  if (file < 0) {
    return {};
  }
  constexpr size_t STEP = 1 << 20;
  std::vector<char> bytes;
  size_t size = 0;
  ssize_t count;
  do {
    bytes.resize(size + STEP);
    count = read(file, bytes.data() + size, STEP);
    size += std::max<ssize_t>(count, 0);
  } while (count > 0);
  bytes.resize(size);
  close(file);
  return bytes;
}

/* The blob, kept where it is, as the device caches a network's tensors by its address. */
Data loadWeights(const char *name, const std::function<bool()> &cancelled, bool &fetching)
{
  static std::map<std::string, std::vector<char>> loaded;
  static std::mutex mutex;
  fetching = false;
  std::unique_lock<std::mutex> lock(mutex);
  auto found = loaded.find(name);
  if (found == loaded.end()) {
    lock.unlock();
    const std::string path = std::string("/blender/oidn/") + name + ".tza";
    std::vector<char> bytes = readFile(path, cancelled, fetching);
    if (bytes.empty()) {
      return Data();
    }
    unlink(path.c_str());
    lock.lock();
    found = loaded.emplace(name, std::move(bytes)).first;
  }
  return Data(found->second.data(), found->second.size());
}

/* port-override: the CPU device is linked in, and WASI has no shared libraries to load others from. */
ModuleLoader::ModuleLoader() {}
bool ModuleLoader::load(const std::string & /*name*/)
{
  return false;
}

OIDN_NAMESPACE_END
