/* A warning and an error in the window manager's reports, from any of the module's threads
 * (src/windowmanager/wm-reports.js). */
#pragma once

#ifdef __cplusplus
extern "C" {
#endif
__attribute__((import_module("env"), import_name("report_warning"))) void report_warning(const char *message);
__attribute__((import_module("env"), import_name("report_error"))) void report_error(const char *message);
#ifdef __cplusplus
}
#endif
