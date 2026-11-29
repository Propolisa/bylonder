target datalayout = "e-p:32:32-i64:64-v16:16-v24:32-v32:32-v48:64-v96:128-v192:256-v256:256-v512:512-v1024:1024-n32"
target triple = "spir-unknown-unknown"

@sd = internal addrspace(8) global [8 x <4 x float>] zeroinitializer, align 16

define internal float @get(ptr addrspace(8) %c) noinline {
  %p = getelementptr inbounds <4 x float>, ptr addrspace(8) %c, i32 1, i32 2
  %v = load float, ptr addrspace(8) %p, align 4
  %q = getelementptr inbounds <4 x float>, ptr addrspace(8) %c, i32 0, i32 1
  store float %v, ptr addrspace(8) %q, align 4
  ret float %v
}

define spir_kernel void @k(ptr addrspace(1) %out) !reqd_work_group_size !0 {
  %i = call i32 @_Z13get_global_idj(i32 0)
  %j = and i32 %i, 3
  %c = getelementptr inbounds [8 x <4 x float>], ptr addrspace(8) @sd, i32 0, i32 %j
  %v = call float @get(ptr addrspace(8) %c)
  %c2 = getelementptr inbounds [8 x <4 x float>], ptr addrspace(8) @sd, i32 0, i32 5
  %v2 = call float @get(ptr addrspace(8) %c2)
  %s = fadd float %v, %v2
  store float %s, ptr addrspace(1) %out, align 4
  ret void
}
declare i32 @_Z13get_global_idj(i32)
!0 = !{i32 64, i32 1, i32 1}
