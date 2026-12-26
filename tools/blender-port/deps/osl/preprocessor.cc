/* port-override: OSL's compiler preprocesses a shader with Clang as a library; here simplecpp (0BSD) does, with the same
 * output: the tokens on their lines, `# line "file"` where the file or the line jumps, and the pragmas OSL reads. */
#include <sstream>

#include "oslcomp_pvt.h"
#include <OpenImageIO/filesystem.h>
#include <OpenImageIO/strutil.h>
#include <simplecpp.h>

#include "guard.h"

/* simplecpp throws for a macro used wrongly: here it stops preprocess_buffer's guarded() with the message. What it
 * includes comes first, as the standard headers throw too. */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <climits>
#include <cmath>
#include <cstring>
#include <ctime>
#include <exception>
#include <fstream>
#include <iostream>
#include <istream>
#include <list>
#include <map>
#include <memory>
#include <set>
#include <stack>
#include <stdexcept>
#include <sys/stat.h>
#include <unordered_map>
#include <utility>
#include <vector>
namespace {
std::string error_at(const simplecpp::Location &location, const std::string &message)
{
  return OSL::fmtformat("{}:{}: error: {}", location.file(), location.line, message);
}
struct Thrown {
  template<class E> [[noreturn]] void operator=(const E &e)
  {
    if constexpr (requires { e.what(); }) {
      stop_guarded(e.what());
    }
    else if constexpr (requires { e.what.size(); }) {
      stop_guarded(error_at(e.location, e.what));
    }
    else {
      stop_guarded(e.msg);
    }
  }
};
}  // namespace
#define throw Thrown() =
#include "simplecpp.cpp"
#undef throw

OSL_NAMESPACE_BEGIN
namespace pvt {

/* The tokens a shader and its headers may come to: macros can multiply them without end. */
constexpr int MOST_TOKENS = 2000000;

/* simplecpp drops pragmas: they pass through it as a word of their own. It also forgets the space after an operator of
 * two characters, which a macro's # keeps. */
constexpr const char *PRAGMA = "__osl_pragma__";
/* A float's place is its point's. */
static size_t start_of(const simplecpp::Token *t)
{
  const size_t point = t->number ? t->str().find('.') : std::string::npos;
  return t->location.col - (point == std::string::npos ? 0 : point);
}
/* What simplecpp accepts without a word and Clang does not: a block without its end, two #else, and a directive there is
 * not, outside of blocks, which may be skipped. */
struct Conditionals {
  struct Block {
    simplecpp::Location location;
    bool has_else;
  };
  std::vector<Block> blocks;

  void directive(const simplecpp::Token *t)
  {
    static const std::set<std::string> others = {"define", "undef", "include", "error", "warning", "pragma", "line", "elif", "elifdef", "elifndef"};
    const std::string &name = t->str();
    if (name == "if" || name == "ifdef" || name == "ifndef") {
      blocks.push_back({t->location, false});
    }
    else if (name == "else" || name == "endif") {
      /* One without a block simplecpp reports. */
      if (blocks.empty()) {
        return;
      }
      if (name == "endif") {
        blocks.pop_back();
      }
      else if (std::exchange(blocks.back().has_else, true)) {
        stop_guarded(error_at(t->location, "#else after #else"));
      }
    }
    else if (blocks.empty() && !t->number && !others.count(name)) {
      stop_guarded(error_at(t->location, "there is no directive #" + name));
    }
  }
  void end()
  {
    if (!blocks.empty()) {
      stop_guarded(error_at(blocks.back().location, "a conditional without its #endif"));
    }
  }
};

static void read_directives(simplecpp::TokenList &tokens)
{
  Conditionals conditionals;
  for (simplecpp::Token *t = tokens.front(); t;) {
    simplecpp::Token *next = t->next;
    t->whitespaceahead = next && (next->location.line != t->location.line || start_of(next) > start_of(t) + t->str().size());
    const bool starts = !t->previous || t->previous->location.line != t->location.line;
    if (t->op == '#' && starts && next && next->location.line == t->location.line) {
      conditionals.directive(next);
      if (next->str() == "pragma" && !(next->next && next->next->str() == "once")) {
        next->setstr(PRAGMA);
        tokens.deleteToken(t);
      }
    }
    t = next;
  }
  conditionals.end();
}

bool OSLCompilerImpl::preprocess_buffer(const std::string &buffer, const std::string &filename, const std::string &stdoslpath,
                                        const std::vector<std::string> &defines, const std::vector<std::string> &includepaths, std::string &result)
{
  simplecpp::DUI options;
  options.removeComments = true;
  options.defines = {fmtformat("OSL_VERSION_MAJOR={}", OSL_LIBRARY_VERSION_MAJOR), fmtformat("OSL_VERSION_MINOR={}", OSL_LIBRARY_VERSION_MINOR),
                     fmtformat("OSL_VERSION_PATCH={}", OSL_LIBRARY_VERSION_PATCH), fmtformat("OSL_VERSION={}", OSL_LIBRARY_VERSION_CODE)};
  for (const std::string &d : defines) {
    if (d[1] == 'D') {
      options.defines.push_back(d.substr(2));
    }
    else {
      options.undefined.insert(d.substr(2));
    }
  }
  options.includePaths.assign(includepaths.begin(), includepaths.end());
  options.includePaths.push_front(OIIO::Filesystem::parent_path(filename));
  if (!stdoslpath.empty()) {
    options.includes.push_back(stdoslpath);
  }

  std::vector<std::string> files;
  simplecpp::OutputList messages;
  simplecpp::TokenList output(files);
  simplecpp::tokens_left = MOST_TOKENS;
  std::string errors = guarded([&] {
    std::istringstream source(buffer);
    simplecpp::TokenList raw(source, files, filename, &messages);
    raw.removeComments();
    read_directives(raw);
    simplecpp::FileDataCache cache = simplecpp::load(raw, files, options, &messages);
    for (auto &file : cache) {
      read_directives(file->tokens);
    }
    simplecpp::preprocess(output, raw, files, cache, options, &messages);
  });
  if (errors.empty()) {
    for (const simplecpp::Output &m : messages) {
      if (m.type != simplecpp::Output::WARNING && m.type != simplecpp::Output::PORTABILITY_BACKSLASH) {
        errors += (errors.empty() ? "" : "\n") + error_at(m.location, m.msg);
      }
    }
  }
  if (!errors.empty()) {
    errorfmt(ustring(), -1, "{}", errors);
    return false;
  }

  std::ostringstream out;
  const simplecpp::Location *at = nullptr;
  unsigned line = 0;
  for (const simplecpp::Token *t = output.cfront(); t; t = t->next) {
    const simplecpp::Location &l = t->location;
    const bool jump = !at || at->fileIndex != l.fileIndex || l.line < line || l.line > line + 8;
    if (jump) {
      out << "\n# " << l.line << " \"" << OIIO::Strutil::escape_chars(l.file()) << "\"\n";
      line = l.line;
    }
    for (; line < l.line; line++) {
      out << '\n';
    }
    if (t->str() == PRAGMA) {
      out << "#pragma";
    }
    else {
      /* `[[` is one token to OSL's lexer; between any others a space keeps them apart. */
      const bool apart = !jump && t->previous && t->previous->location.line == l.line && !(t->op == '[' && t->previous->op == '[');
      out << (apart ? " " : "") << t->str();
    }
    at = &l;
  }
  out << '\n';
  result = out.str();
  return true;
}

}  // namespace pvt
OSL_NAMESPACE_END
