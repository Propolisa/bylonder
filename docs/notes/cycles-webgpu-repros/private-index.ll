target datalayout = "e-p:32:32-i64:64-v16:16-v24:32-v32:32-v48:64-v96:128-v192:256-v256:256-v512:512-v1024:1024-n32"
target triple = "spir-unknown-unknown"

@sd = internal addrspace(8) global [4 x <4 x float>] zeroinitializer, align 16

define internal float @get(i32 %w) noinline {
  %q = lshr i32 %w, 2
  %r = and i32 %w, 3
  %p = getelementptr inbounds [4 x <4 x float>], ptr addrspace(8) @sd, i32 0, i32 %q, i32 %r
  %v = load float, ptr addrspace(8) %p, align 4
  ret float %v
}

define internal void @set(i32 %w, float %x) noinline {
  %q = lshr i32 %w, 2
  %r = and i32 %w, 3
  %p = getelementptr inbounds [4 x <4 x float>], ptr addrspace(8) @sd, i32 0, i32 %q, i32 %r
  store float %x, ptr addrspace(8) %p, align 4
  ret void
}

define spir_kernel void @k(ptr addrspace(1) %out) !reqd_work_group_size !0 {
  %i = call i32 @_Z13get_global_idj(i32 0)
  call void @set(i32 %i, float 2.0)
  %v = call float @get(i32 %i)
  store float %v, ptr addrspace(1) %out, align 4
  ret void
}
declare i32 @_Z13get_global_idj(i32)
!0 = !{i32 64, i32 1, i32 1}
