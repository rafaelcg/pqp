/*
 * CPU time of a process, of the children it has now and of all it ever had, on
 * macOS. `ps` counts it in hundredths of a second, which is more than Postgres
 * needs for a hundred of the queries `eval.mts` counts. Built by `meter.mts`.
 *
 *   cpu <pid>     "<pid> <ns>" for it and each child, then "ended <ns>"
 */
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>

static mach_timebase_info_data_t base;
static unsigned long long ns(unsigned long long ticks) { return ticks * base.numer / base.denom; }

static int one(int pid, struct rusage_info_v1 *out) {
  return proc_pid_rusage(pid, RUSAGE_INFO_V1, (rusage_info_t *)out);
}

int main(int argc, char **argv) {
  static int pids[4096];
  struct rusage_info_v1 used;
  int parent = argc == 2 ? atoi(argv[1]) : 0;
  mach_timebase_info(&base);
  if (parent <= 0 || one(parent, &used) != 0) return 1;
  printf("%d %llu\n", parent, ns(used.ri_user_time + used.ri_system_time));
  int bytes = proc_listpids(PROC_PPID_ONLY, (uint32_t)parent, pids, sizeof pids);
  for (int i = 0; i < bytes / (int)sizeof *pids; i++) {
    if (pids[i] > 0 && one(pids[i], &used) == 0)
      printf("%d %llu\n", pids[i], ns(used.ri_user_time + used.ri_system_time));
  }
  /* Last, so that a child that ends meanwhile is not missed by both. */
  if (one(parent, &used) != 0) return 1;
  printf("ended %llu\n", ns(used.ri_child_user_time + used.ri_child_system_time));
  return 0;
}
