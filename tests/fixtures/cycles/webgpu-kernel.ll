; ModuleID = 'webgpu-kernel.cpp'
source_filename = "webgpu-kernel.cpp"
target datalayout = "e-p:32:32-i64:64-i128:128-v16:16-v32:32-n16:32:64"
target triple = "nvptx-unknown-unknown"

%struct.Params = type { ptr, ptr, ptr, i32 }
%struct.Shading = type { i32, [4 x %struct.Closure] }
%struct.Closure = type { i32, float, [2 x float] }

@kernel_params = external dso_local local_unnamed_addr constant %struct.Params, align 4
@webgpu_uses_EXTRA = external dso_local local_unnamed_addr constant i32, align 4

; Function Attrs: minsize mustprogress nounwind optsize
define dso_local void @kernel_gpu_shade(ptr nocapture noundef readonly %queue, ptr nocapture noundef readnone %render_buffer, i32 noundef %count) local_unnamed_addr #0 {
entry:
  %sd = alloca %struct.Shading, align 4
  %call = tail call i32 @webgpu_global_id() #6
  %cmp.not = icmp slt i32 %call, %count
  br i1 %cmp.not, label %if.end, label %cleanup

if.end:                                           ; preds = %entry
  %arrayidx = getelementptr inbounds i32, ptr %queue, i32 %call
  %0 = load i32, ptr %arrayidx, align 4, !tbaa !3
  call void @llvm.lifetime.start.p0(i64 68, ptr nonnull %sd) #7
  store i32 0, ptr %sd, align 4, !tbaa !7
  %1 = load ptr, ptr @kernel_params, align 4, !tbaa !9
  %2 = getelementptr float, ptr %1, i32 %0
  %3 = load i32, ptr @webgpu_uses_EXTRA, align 4
  %tobool = icmp ne i32 %3, 0
  %4 = load i32, ptr getelementptr inbounds (%struct.Params, ptr @kernel_params, i32 0, i32 3), align 4
  %tobool7 = icmp ne i32 %4, 0
  %or.cond = select i1 %tobool, i1 %tobool7, i1 false
  br label %for.cond

for.cond:                                         ; preds = %sw.epilog, %if.end
  %i.0 = phi i32 [ 0, %if.end ], [ %inc, %sw.epilog ]
  %exitcond.not = icmp eq i32 %i.0, 3
  br i1 %exitcond.not, label %for.cond.cleanup, label %for.body

for.cond.cleanup:                                 ; preds = %for.cond
  %5 = load ptr, ptr getelementptr inbounds (%struct.Params, ptr @kernel_params, i32 0, i32 1), align 4, !tbaa !12
  %call11 = tail call nnan ninf nsz contract fastcc noundef nofpclass(nan inf) float @sum(ptr noundef %5, i32 noundef 8) #8
  %6 = load i32, ptr %sd, align 4, !tbaa !7
  %smax = tail call i32 @llvm.smax.i32(i32 %6, i32 0)
  br label %for.cond13

for.body:                                         ; preds = %for.cond
  %arrayidx3 = getelementptr float, ptr %2, i32 %i.0
  %7 = load float, ptr %arrayidx3, align 4, !tbaa !13
  %conv = fptosi float %7 to i32
  switch i32 %conv, label %sw.epilog [
    i32 0, label %sw.bb
    i32 1, label %sw.bb4
    i32 2, label %sw.bb4
    i32 7, label %sw.bb6
  ]

sw.bb:                                            ; preds = %for.body
  call fastcc void @add_closure(ptr noundef nonnull %sd, i32 noundef 1, float noundef nofpclass(nan inf) %7) #8
  br label %sw.epilog

sw.bb4:                                           ; preds = %for.body, %for.body
  %add5 = fadd nnan ninf nsz contract float %7, 1.000000e+00
  call fastcc void @add_closure(ptr noundef nonnull %sd, i32 noundef 2, float noundef nofpclass(nan inf) %add5) #8
  br label %sw.epilog

sw.bb6:                                           ; preds = %for.body
  br i1 %or.cond, label %if.then8, label %sw.epilog

if.then8:                                         ; preds = %sw.bb6
  %call9 = tail call nnan ninf nsz contract fastcc noundef nofpclass(nan inf) float @sum(ptr noundef nonnull %1, i32 noundef %0) #8
  call fastcc void @add_closure(ptr noundef nonnull %sd, i32 noundef 7, float noundef nofpclass(nan inf) %call9) #8
  br label %sw.epilog

sw.epilog:                                        ; preds = %for.body, %sw.bb6, %if.then8, %sw.bb4, %sw.bb
  %inc = add nuw nsw i32 %i.0, 1
  br label %for.cond, !llvm.loop !15

for.cond13:                                       ; preds = %for.body17, %for.cond.cleanup
  %result.0 = phi float [ %call11, %for.cond.cleanup ], [ %add23, %for.body17 ]
  %i12.0 = phi i32 [ 0, %for.cond.cleanup ], [ %inc25, %for.body17 ]
  %exitcond13.not = icmp eq i32 %i12.0, %smax
  br i1 %exitcond13.not, label %for.cond.cleanup16, label %for.body17

for.cond.cleanup16:                               ; preds = %for.cond13
  %arrayidx27 = getelementptr inbounds float, ptr %5, i32 %0
  store float %result.0, ptr %arrayidx27, align 4, !tbaa !13
  %8 = load ptr, ptr getelementptr inbounds (%struct.Params, ptr @kernel_params, i32 0, i32 2), align 4, !tbaa !17
  %add.ptr = getelementptr inbounds i32, ptr %8, i32 3
  %9 = atomicrmw add ptr %add.ptr, i32 1 monotonic, align 4
  call void @llvm.lifetime.end.p0(i64 68, ptr nonnull %sd) #7
  br label %cleanup

for.body17:                                       ; preds = %for.cond13
  %weight19 = getelementptr inbounds %struct.Shading, ptr %sd, i32 0, i32 1, i32 %i12.0, i32 1
  %10 = load float, ptr %weight19, align 4, !tbaa !18
  %and = and i32 %i12.0, 1
  %arrayidx22 = getelementptr inbounds %struct.Shading, ptr %sd, i32 0, i32 1, i32 %i12.0, i32 2, i32 %and
  %11 = load float, ptr %arrayidx22, align 4, !tbaa !13
  %mul = fmul nnan ninf nsz contract float %10, %11
  %add23 = fadd nnan ninf nsz contract float %result.0, %mul
  %inc25 = add nuw i32 %i12.0, 1
  br label %for.cond13, !llvm.loop !20

cleanup:                                          ; preds = %entry, %for.cond.cleanup16
  ret void
}

; Function Attrs: mustprogress nocallback nofree nosync nounwind willreturn memory(argmem: readwrite)
declare void @llvm.lifetime.start.p0(i64 immarg, ptr nocapture) #1

; Function Attrs: minsize optsize
declare dso_local i32 @webgpu_global_id() local_unnamed_addr #2

; Function Attrs: minsize mustprogress nofree noinline norecurse nosync nounwind optsize willreturn memory(argmem: readwrite)
define internal fastcc void @add_closure(ptr nocapture noundef %sd, i32 noundef %type, float noundef nofpclass(nan inf) %weight) unnamed_addr #3 {
entry:
  %0 = load i32, ptr %sd, align 4, !tbaa !7
  %cmp = icmp eq i32 %0, 4
  br i1 %cmp, label %return, label %if.end

if.end:                                           ; preds = %entry
  %and = and i32 %type, 1
  %arrayidx4 = getelementptr inbounds %struct.Shading, ptr %sd, i32 0, i32 1, i32 %0, i32 2, i32 %and
  %mul = fmul nnan ninf nsz contract float %weight, 2.000000e+00
  %weight3 = getelementptr inbounds %struct.Shading, ptr %sd, i32 0, i32 1, i32 %0, i32 1
  %arrayidx = getelementptr inbounds %struct.Shading, ptr %sd, i32 0, i32 1, i32 %0
  %inc = add nsw i32 %0, 1
  store i32 %inc, ptr %sd, align 4, !tbaa !7
  store i32 %type, ptr %arrayidx, align 4, !tbaa !21
  store float %weight, ptr %weight3, align 4, !tbaa !18
  store float %mul, ptr %arrayidx4, align 4, !tbaa !13
  br label %return

return:                                           ; preds = %entry, %if.end
  ret void
}

; Function Attrs: minsize mustprogress nofree noinline norecurse nosync nounwind optsize willreturn memory(argmem: read)
define internal fastcc noundef nofpclass(nan inf) float @sum(ptr nocapture noundef readonly %from, i32 noundef %count) unnamed_addr #4 {
entry:
  %smax = tail call i32 @llvm.smax.i32(i32 %count, i32 0)
  br label %for.cond

for.cond:                                         ; preds = %if.end, %entry
  %total.0 = phi float [ 0.000000e+00, %entry ], [ %add, %if.end ]
  %i.0 = phi i32 [ 0, %entry ], [ %inc, %if.end ]
  %exitcond.not = icmp eq i32 %i.0, %smax
  br i1 %exitcond.not, label %cleanup, label %for.body

for.body:                                         ; preds = %for.cond
  %arrayidx = getelementptr inbounds float, ptr %from, i32 %i.0
  %0 = load float, ptr %arrayidx, align 4, !tbaa !13
  %cmp1 = fcmp nnan ninf nsz contract olt float %0, 0.000000e+00
  br i1 %cmp1, label %cleanup, label %if.end

if.end:                                           ; preds = %for.body
  %add = fadd nnan ninf nsz contract float %total.0, %0
  %inc = add nuw i32 %i.0, 1
  br label %for.cond, !llvm.loop !22

cleanup:                                          ; preds = %for.body, %for.cond
  ret float %total.0
}

; Function Attrs: mustprogress nocallback nofree nosync nounwind willreturn memory(argmem: readwrite)
declare void @llvm.lifetime.end.p0(i64 immarg, ptr nocapture) #1

; Function Attrs: nocallback nofree nosync nounwind speculatable willreturn memory(none)
declare i32 @llvm.smax.i32(i32, i32) #5

attributes #0 = { minsize mustprogress nounwind optsize "frame-pointer"="all" "no-infs-fp-math"="true" "no-nans-fp-math"="true" "no-signed-zeros-fp-math"="true" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-features"="+ptx42,+sm_20" }
attributes #1 = { mustprogress nocallback nofree nosync nounwind willreturn memory(argmem: readwrite) }
attributes #2 = { minsize optsize "frame-pointer"="all" "no-infs-fp-math"="true" "no-nans-fp-math"="true" "no-signed-zeros-fp-math"="true" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-features"="+ptx42,+sm_20" }
attributes #3 = { minsize mustprogress nofree noinline norecurse nosync nounwind optsize willreturn memory(argmem: readwrite) "frame-pointer"="all" "no-infs-fp-math"="true" "no-nans-fp-math"="true" "no-signed-zeros-fp-math"="true" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-features"="+ptx42,+sm_20" }
attributes #4 = { minsize mustprogress nofree noinline norecurse nosync nounwind optsize willreturn memory(argmem: read) "frame-pointer"="all" "no-infs-fp-math"="true" "no-nans-fp-math"="true" "no-signed-zeros-fp-math"="true" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-features"="+ptx42,+sm_20" }
attributes #5 = { nocallback nofree nosync nounwind speculatable willreturn memory(none) }
attributes #6 = { minsize nounwind optsize }
attributes #7 = { nounwind }
attributes #8 = { minsize optsize }

!llvm.linker.options = !{}
!llvm.module.flags = !{!0, !1}
!llvm.ident = !{!2}

!0 = !{i32 1, !"wchar_size", i32 4}
!1 = !{i32 7, !"frame-pointer", i32 2}
!2 = !{!"Ubuntu clang version 18.1.3 (1ubuntu1)"}
!3 = !{!4, !4, i64 0}
!4 = !{!"int", !5, i64 0}
!5 = !{!"omnipotent char", !6, i64 0}
!6 = !{!"Simple C++ TBAA"}
!7 = !{!8, !4, i64 0}
!8 = !{!"_ZTS7Shading", !4, i64 0, !5, i64 4}
!9 = !{!10, !11, i64 0}
!10 = !{!"_ZTS6Params", !11, i64 0, !11, i64 4, !11, i64 8, !4, i64 12}
!11 = !{!"any pointer", !5, i64 0}
!12 = !{!10, !11, i64 4}
!13 = !{!14, !14, i64 0}
!14 = !{!"float", !5, i64 0}
!15 = distinct !{!15, !16}
!16 = !{!"llvm.loop.mustprogress"}
!17 = !{!10, !11, i64 8}
!18 = !{!19, !14, i64 4}
!19 = !{!"_ZTS7Closure", !4, i64 0, !14, i64 4, !5, i64 8}
!20 = distinct !{!20, !16}
!21 = !{!19, !4, i64 0}
!22 = distinct !{!22, !16}
