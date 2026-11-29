target datalayout = "e-p:32:32-i64:64-v16:16-v24:32-v32:32-v48:64-v96:128-v192:256-v256:256-v512:512-v1024:1024-n32"
target triple = "spir-unknown-unknown"

define internal float @get(ptr %c, i32 %j) noinline {
  %p = getelementptr inbounds [8 x <4 x float>], ptr %c, i32 0, i32 %j, i32 2
  %v = load float, ptr %p, align 4
  %q = getelementptr inbounds [8 x <4 x float>], ptr %c, i32 0, i32 0, i32 1
  store float %v, ptr %q, align 4
  ret float %v
}

define spir_kernel void @k(ptr addrspace(1) %out) !reqd_work_group_size !0 {
  %sd = alloca [8 x <4 x float>], align 16
  %i = call i32 @_Z13get_global_idj(i32 0)
  %j = and i32 %i, 3
  %v = call float @get(ptr %sd, i32 %j)
  %v2 = call float @get(ptr %sd, i32 5)
  %s = fadd float %v, %v2
  store float %s, ptr addrspace(1) %out, align 4
  ret void
}
declare i32 @_Z13get_global_idj(i32)
!0 = !{i32 64, i32 1, i32 1}
