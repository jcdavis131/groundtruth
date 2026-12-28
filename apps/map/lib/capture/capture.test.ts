// @vitest-environment node
// Capture manifest, gates, memory plan and licence gate. Counterexamples
// matter as much as passes: each gate is shown refusing the thing it
// exists to refuse.
import { describe, expect, it } from "vitest";
import {
  CAPTURE_STAGES,
  advanceStage,
  canTransition,
  evaluateLicenseGate,
  evaluateQuality,
  isPinnedVersion,
  nextStage,
  planCaptureRun,
  predictPeakMemory,
  validateCaptureProject,
  validateExport,
  type CaptureProject,
  type StageRecord,
} from "./capture";

function stageRecord(stage: StageRecord["stage"], patch: Partial<StageRecord> = {}): StageRecord {
  return {
    stage,
    experimental: stage === "track",
    methodExplained: "structure-from-motion bundle adjustment",
    toolVersion: "1.4.2",
    ...patch,
  };
}

function project(patch: Partial<CaptureProject> = {}): CaptureProject {
  return {
    id: "harbor-survey-01",
    sourceKind: "drone-survey",
    cameraModel: "pinhole",
    georeference: { gcpCount: 5, rtk: true, crs: "EPSG:32614", crsMissingReason: null },
    stages: [stageRecord("source"), stageRecord("range")],
    currentStage: "range",
    localFirstNoUpload: true,
    ...patch,
  };
}

describe("stage transitions", () => {
  it("walks Source to Export one step at a time, then stops", () => {
    expect(CAPTURE_STAGES).toEqual([
      "source", "range", "mask", "track", "dataset", "train", "edit", "export",
    ]);
    for (let i = 0; i < CAPTURE_STAGES.length - 1; i++) {
      expect(canTransition(CAPTURE_STAGES[i], CAPTURE_STAGES[i + 1])).toBe(true);
      expect(nextStage(CAPTURE_STAGES[i])).toBe(CAPTURE_STAGES[i + 1]);
    }
    expect(nextStage("export")).toBeNull();
  });

  it("refuses skipping and going backwards (counterexamples)", () => {
    expect(canTransition("source", "track")).toBe(false);
    expect(canTransition("train", "mask")).toBe(false);
    const skipped = advanceStage(project(), stageRecord("track"));
    expect(skipped.ok).toBe(false);
    expect(skipped.project).toBeNull();
    expect(skipped.errors.join(" ")).toMatch(/one step at a time/);
  });

  it("advances immutably and keeps the experimental badge per stage", () => {
    const before = project();
    const moved = advanceStage(before, stageRecord("mask", { experimental: true }));
    expect(moved.ok).toBe(true);
    expect(moved.project?.currentStage).toBe("mask");
    expect(moved.project?.stages.at(-1)?.experimental).toBe(true);
    expect(before.currentStage).toBe("range");
    expect(before.stages).toHaveLength(2);
  });
});

describe("manifest validation", () => {
  it("accepts a complete manifest", () => {
    expect(validateCaptureProject(project())).toEqual({ ok: true, errors: [] });
  });

  it("missing CRS is null plus reason, and both halves are enforced", () => {
    const honest = project({
      georeference: { gcpCount: 0, rtk: false, crs: null, crsMissingReason: "no GCP survey yet" },
    });
    expect(validateCaptureProject(honest).ok).toBe(true);

    const bareNull = project({
      georeference: { gcpCount: 0, rtk: false, crs: null, crsMissingReason: null },
    });
    const verdict = validateCaptureProject(bareNull);
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.join(" ")).toMatch(/null without a crsMissingReason/);

    const both = project({
      georeference: { gcpCount: 1, rtk: false, crs: "EPSG:4326", crsMissingReason: "stale" },
    });
    expect(validateCaptureProject(both).ok).toBe(false);
  });

  it("a stage without a methods-explained name fails validation", () => {
    const silent = project({
      stages: [stageRecord("source", { methodExplained: "  " }), stageRecord("range")],
    });
    const verdict = validateCaptureProject(silent);
    expect(verdict.ok).toBe(false);
    expect(verdict.errors.join(" ")).toMatch(/methodExplained is missing/);
  });

  it("tool versions must be pinned for reproducibility", () => {
    expect(isPinnedVersion("1.4.2")).toBe(true);
    expect(isPinnedVersion("v2.0.0-rc.1")).toBe(true);
    expect(isPinnedVersion("latest")).toBe(false);
    expect(isPinnedVersion("^1.4.0")).toBe(false);
    expect(isPinnedVersion("")).toBe(false);
    const floating = project({
      stages: [stageRecord("source", { toolVersion: "latest" }), stageRecord("range")],
    });
    expect(validateCaptureProject(floating).ok).toBe(false);
  });

  it("out-of-order stages and a lying currentStage fail", () => {
    const shuffled = project({
      stages: [stageRecord("range"), stageRecord("source")],
      currentStage: "source",
    });
    expect(validateCaptureProject(shuffled).ok).toBe(false);
    expect(validateCaptureProject(project({ currentStage: "train" })).ok).toBe(false);
  });
});

describe("quality gates", () => {
  const good = {
    registeredRatio: 0.95,
    reprojectionErrorPx: 0.4,
    meanTrackLength: 6,
    coverageRatio: 0.9,
  };

  it("passes when every gate is met, with no reasons", () => {
    const verdict = evaluateQuality(good);
    expect(verdict.verdict).toBe("pass");
    expect(verdict.reasons).toEqual([]);
    expect(verdict.checks).toHaveLength(4);
  });

  it.each([
    ["registeredRatio", { ...good, registeredRatio: 0.5 }],
    ["reprojectionErrorPx", { ...good, reprojectionErrorPx: 2.5 }],
    ["meanTrackLength", { ...good, meanTrackLength: 1.5 }],
    ["coverageRatio", { ...good, coverageRatio: 0.3 }],
  ])("counterexample: %s alone failing fails the verdict with its reason", (name, metrics) => {
    const verdict = evaluateQuality(metrics);
    expect(verdict.verdict).toBe("fail");
    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.checks.find((c) => c.name === name)?.pass).toBe(false);
  });

  it("an unmeasured metric is missing, not zero, and fails its gate", () => {
    const verdict = evaluateQuality({ ...good, coverageRatio: null });
    expect(verdict.verdict).toBe("fail");
    expect(verdict.reasons.join(" ")).toMatch(/coverageRatio was not measured/);
    expect(verdict.checks.find((c) => c.name === "coverageRatio")?.value).toBeNull();
  });
});

describe("peak-memory prediction", () => {
  const base = { images: 200, featuresPerImage: 4000, points: 120000 };

  it("labels the figure an estimate and names its inputs", () => {
    const prediction = predictPeakMemory(base);
    expect(prediction.kind).toBe("estimate");
    expect(prediction.inputs).toContain("images");
    expect(prediction.inputs).toContain("featuresPerImage");
    expect(prediction.inputs).toContain("points");
    expect(prediction.inputValues).toMatchObject(base);
    expect(prediction.predictedPeakBytes).toBeGreaterThan(0);
  });

  it("is monotonic in every input, across the solver switch too", () => {
    const at = (patch: Partial<typeof base>) => predictPeakMemory({ ...base, ...patch });
    expect(at({ images: 201 }).predictedPeakBytes).toBeGreaterThan(at({}).predictedPeakBytes);
    expect(at({ featuresPerImage: 4001 }).predictedPeakBytes).toBeGreaterThan(
      at({}).predictedPeakBytes,
    );
    expect(at({ points: 120001 }).predictedPeakBytes).toBeGreaterThan(at({}).predictedPeakBytes);
    // Sweep image counts through the dense-to-PCG switch: never decreases.
    let previous = -1;
    for (const images of [10, 100, 500, 1000, 2000, 5000]) {
      const bytes = predictPeakMemory({ ...base, images }).predictedPeakBytes;
      expect(bytes).toBeGreaterThan(previous);
      previous = bytes;
    }
  });

  it("chooses dense Schur under the limit and iterative PCG over it", () => {
    const small = predictPeakMemory({ images: 50, featuresPerImage: 2000, points: 20000 });
    expect(small.solver).toBe("dense-schur");
    expect(small.chosenSolverPeakBytes).toBe(small.predictedPeakBytes);

    const large = predictPeakMemory({ images: 4000, featuresPerImage: 4000, points: 900000 });
    expect(large.predictedPeakBytes).toBeGreaterThan(512 * 1024 * 1024);
    expect(large.solver).toBe("iterative-pcg");
    expect(large.solverReason).toMatch(/PCG/);
    expect(large.chosenSolverPeakBytes).toBeLessThan(large.predictedPeakBytes);
  });

  it("refuses nonsense inputs instead of estimating from them", () => {
    expect(() => predictPeakMemory({ ...base, images: -1 })).toThrow(/images/);
    expect(() => predictPeakMemory({ ...base, points: Number.NaN })).toThrow(/points/);
  });
});

describe("browser capability plan", () => {
  const memory = { images: 100, featuresPerImage: 3000, points: 50000 };

  it("plans WebGPU when present, WASM workers otherwise, always local-first", () => {
    const gpu = planCaptureRun({ webgpu: true, wasm: true, workers: true }, memory);
    expect(gpu).toMatchObject({ supported: true, execution: "webgpu", localFirstNoUpload: true });
    const cpu = planCaptureRun({ webgpu: false, wasm: true, workers: true }, memory);
    expect(cpu).toMatchObject({ supported: true, execution: "wasm-workers" });
    expect(cpu.unsupportedReason).toBeNull();
  });

  it("unsupported browsers get an honest reason, not a silent fallback", () => {
    const noWasm = planCaptureRun({ webgpu: true, wasm: false, workers: true }, memory);
    expect(noWasm.supported).toBe(false);
    expect(noWasm.execution).toBeNull();
    expect(noWasm.unsupportedReason).toMatch(/WebAssembly/);
    expect(noWasm.unsupportedReason).toMatch(/no upload fallback/);

    const bare = planCaptureRun({ webgpu: false, wasm: false, workers: false }, memory);
    expect(bare.unsupportedReason).toMatch(/WebAssembly and Web Workers/);
  });
});

describe("licence gate and exports", () => {
  it("rejects vendoring GPL code (counterexample)", () => {
    const verdict = evaluateLicenseGate({
      artifactKind: "code",
      license: "GPL-3.0-or-later",
      vendored: true,
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons.join(" ")).toMatch(/vendoring GPL-3\.0-or-later code is rejected/);
  });

  it("rejects non-commercial weights (counterexample)", () => {
    const verdict = evaluateLicenseGate({ artifactKind: "weights", license: "CC-BY-NC-4.0" });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons.join(" ")).toMatch(/non-commercial weights/);
  });

  it("allows MIT tooling and GPL-tool-produced assets with provenance", () => {
    expect(evaluateLicenseGate({ artifactKind: "code", license: "MIT", vendored: true }).allowed)
      .toBe(true);
    expect(evaluateLicenseGate({ artifactKind: "asset", license: "GPL-3.0-or-later" }).allowed)
      .toBe(true);
  });

  it("an unnamed or unrecognised licence is missing, not permissive", () => {
    expect(evaluateLicenseGate({ artifactKind: "asset", license: "" }).allowed).toBe(false);
    expect(evaluateLicenseGate({ artifactKind: "asset", license: "SomeCustomTerms-1.0" }).allowed)
      .toBe(false);
  });

  it("every named export target validates with full provenance", () => {
    const provenance = {
      source: "harbor-survey-01",
      tool: "capture-pipeline",
      license: "MIT",
      date: "2026-12-28",
    };
    for (const target of [
      "ply", "las", "copc", "gltf", "3d-tiles",
      "dem-geotiff", "orthophoto", "colmap", "transforms-json",
    ] as const) {
      expect(validateExport({ target, provenance })).toEqual({ ok: true, errors: [] });
    }
  });

  it("exports without provenance, or smuggling vendored GPL code, fail", () => {
    const bare = validateExport({
      target: "ply",
      provenance: { source: "", tool: "", license: "", date: "not-a-date" },
    });
    expect(bare.ok).toBe(false);
    expect(bare.errors.length).toBeGreaterThanOrEqual(4);

    const smuggled = validateExport({
      target: "gltf",
      artifactKind: "code",
      vendored: true,
      provenance: {
        source: "harbor-survey-01",
        tool: "outside-tool",
        license: "GPL-3.0-or-later",
        date: "2026-12-28",
      },
    });
    expect(smuggled.ok).toBe(false);
  });
});
