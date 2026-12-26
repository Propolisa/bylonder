/* The module is built without C++ exceptions: one that is thrown ends its thread, as any trap does. What a user's
 * shader can make fail (a macro used wrongly, a regular expression, a compile that runs out of stack) runs in
 * guarded(), under JavaScript's try (src/port/side-modules.js): where it stops, the frames down to there are dropped
 * without their destructors. */
#pragma once
#include <string>

extern "C" {
[[noreturn]] __attribute__((import_module("env"), import_name("guard_stop"))) void guard_stop(const char *message);
__attribute__((import_module("env"), import_name("guard_call"))) void guard_call(void (*run)(void *), void *argument,
                                                                                 char *message, int size);
}

/* Ends the guarded() around it, which returns `message`. */
[[noreturn]] inline void stop_guarded(const std::string &message)
{
  guard_stop(message.c_str());
}
/* Runs `run`. What stopped it before its end, or nothing. */
template<class F> std::string guarded(F &&run)
{
  char message[1024] = "";
  guard_call([](void *f) { (*static_cast<F *>(f))(); }, &run, message, sizeof(message));
  return message;
}
