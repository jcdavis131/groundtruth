// Splat / photogrammetry capture manifest, quality gates, memory planning
// and export licence gate (lib-only slice; no route or UI wiring).
//
// Clean-room concepts only. Two outside tools informed the shape:
//   - LichtFeld Studio (GPL-3.0-or-later): concept inspiration only. No
//     code, text or assets were copied, linked or vendored from it, and
//     nothing here depends on it. Assets a GPL tool produces are a
//     different question from vendoring GPL code; the licence gate below
//     keeps that distinction explicit.
//   - WebSfM (MIT): a separate third-party project. The lessons taken are
//     honesty ones — badge experimental stages as experimental, predict
//     peak memory before allocating, and pick an iterative solver when a
//     dense one would blow the budget. All code here is original.
//
// Record rules honoured: a value worked out here is labelled
// kind: "estimate" and names its inputs; a missing value is null with a
// reason, never a placeholder; licences are named; no large data or
// model weights belong in git, so this module holds manifests and
// arithmetic only. No host names or addresses appear in this file.

// ---------------------------------------------------------------- stages

/** Pipeline stages, in the only order a project may walk them. */
export const CAPTURE_STAGES = [
  "source",
  "range",
  "mask",
  "track",
  "dataset",
  "train",
  "edit",
  "export",
] as const;
export type CaptureStage = (typeof CAPTURE_STAGES)[number];

export type SourceKind =
  | "photos"
  | "video-frames"
  | "drone-survey"
  | "lidar-scan"
  | "existing-dataset";

export type CameraModel = "pinhole" | "fisheye" | "equirectangular";

/**
 * Georeference state. `crs` is a CRS identifier string (for example an
 * EPSG code written as text) or null. Null is honest missing: it must
 * carry `crsMissingReason`, and a present CRS must not carry one.
 */
export interface Georeference {
  /** Ground control points used; 0 is a real count, not missing. */
  gcpCount: number;
  /** Whether RTK/PPK positioning fed the capture. */
  rtk: boolean;
  crs: string | null;
  crsMissingReason: string | null;
}

export interface StageRecord {
  stage: CaptureStage;
  /**
   * Experimental badge for this stage. A stage whose method is not yet
   * proven on real captures must say so here instead of borrowing the
   * credibility of the stages around it.
   */
  experimental: boolean;
  /**
   * Methods-explained: the paper or method name behind this stage, in
   * plain words a reader can look up. Required and non-empty; a stage
   * that cannot name its method does not validate.
   */
  methodExplained: string;
  /**
   * Version-pinned tool version that ran (or will run) this stage, for
   * reproducibility. Floating labels such as "latest" do not validate.
   */
  toolVersion: string;
}

export interface CaptureProject {
  id: string;
  sourceKind: SourceKind;
  cameraModel: CameraModel;
  georeference: Georeference;
  /** Stage records in pipeline order, starting at "source". */
  stages: StageRecord[];
  /** The stage the project currently sits at; the last recorded stage. */
  currentStage: CaptureStage;
  /** Local-first: capture data stays on the device, no upload. */
  localFirstNoUpload: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const SOURCE_KINDS: readonly string[] = [
  "photos",
  "video-frames",
  "drone-survey",
  "lidar-scan",
  "existing-dataset",
];
const CAMERA_MODELS: readonly string[] = ["pinhole", "fisheye", "equirectangular"];

/** A pinned version names one release: no ranges, no floating labels. */
export function isPinnedVersion(version: string): boolean {
  const v = version.trim();
  if (!v) return false;
  if (/^(latest|main|master|head|dev|nightly)$/i.test(v)) return false;
  if (/[\^~<>=|*\s]/.test(v)) return false;
  return /\d/.test(v);
}

/** Only staying put or stepping to the very next stage is a transition. */
export function canTransition(from: CaptureStage, to: CaptureStage): boolean {
  const a = CAPTURE_STAGES.indexOf(from);
  const b = CAPTURE_STAGES.indexOf(to);
  return b === a || b === a + 1;
}

export function nextStage(stage: CaptureStage): CaptureStage | null {
  const i = CAPTURE_STAGES.indexOf(stage);
  return i >= 0 && i < CAPTURE_STAGES.length - 1 ? CAPTURE_STAGES[i + 1] : null;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Validate a capture manifest. Every problem is listed; nothing is
 * repaired or filled in. Missing stays missing (null plus reason).
 */
export function validateCaptureProject(project: CaptureProject): ValidationResult {
  const errors: string[] = [];
  if (!project || typeof project !== "object") {
    return { ok: false, errors: ["project is missing"] };
  }
  if (!nonEmpty(project.id)) errors.push("id is missing");
  if (!SOURCE_KINDS.includes(project.sourceKind)) {
    errors.push(`sourceKind is not a known source kind: ${String(project.sourceKind)}`);
  }
  if (!CAMERA_MODELS.includes(project.cameraModel)) {
    errors.push(`cameraModel is not a known camera model: ${String(project.cameraModel)}`);
  }
  if (typeof project.localFirstNoUpload !== "boolean") {
    errors.push("localFirstNoUpload must be stated as a boolean, not assumed");
  }

  const geo = project.georeference;
  if (!geo || typeof geo !== "object") {
    errors.push("georeference is missing");
  } else {
    if (!Number.isInteger(geo.gcpCount) || geo.gcpCount < 0) {
      errors.push("georeference.gcpCount must be a whole number of 0 or more");
    }
    if (typeof geo.rtk !== "boolean") {
      errors.push("georeference.rtk must be stated as a boolean, not assumed");
    }
    if (geo.crs === null) {
      if (!nonEmpty(geo.crsMissingReason)) {
        errors.push("georeference.crs is null without a crsMissingReason");
      }
    } else if (!nonEmpty(geo.crs)) {
      errors.push("georeference.crs must be a CRS string or null with a reason");
    } else if (geo.crsMissingReason !== null) {
      errors.push("georeference.crs is present but crsMissingReason is also set");
    }
  }

  const stages = project.stages;
  if (!Array.isArray(stages) || stages.length === 0) {
    errors.push("stages is missing or empty; a project records at least its source stage");
  } else {
    stages.forEach((record, i) => {
      const where = `stages[${i}]`;
      if (!record || typeof record !== "object") {
        errors.push(`${where} is missing`);
        return;
      }
      if (record.stage !== CAPTURE_STAGES[i]) {
        errors.push(
          `${where} is ${String(record.stage)} but pipeline order expects ${CAPTURE_STAGES[i] ?? "no further stage"}`,
        );
      }
      if (typeof record.experimental !== "boolean") {
        errors.push(`${where}.experimental badge must be stated as a boolean`);
      }
      if (!nonEmpty(record.methodExplained)) {
        errors.push(`${where}.methodExplained is missing; every stage names its paper or method`);
      }
      if (!nonEmpty(record.toolVersion) || !isPinnedVersion(record.toolVersion)) {
        errors.push(`${where}.toolVersion must be a pinned version, not a floating label or range`);
      }
    });
    const last = stages[stages.length - 1];
    if (last && project.currentStage !== last.stage) {
      errors.push(
        `currentStage is ${String(project.currentStage)} but the last recorded stage is ${String(last.stage)}`,
      );
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Advance one stage. Skipping, going backwards, or advancing past export
 * is refused with reasons; the input project is never mutated.
 */
export function advanceStage(
  project: CaptureProject,
  record: StageRecord,
): { ok: boolean; errors: string[]; project: CaptureProject | null } {
  const errors: string[] = [];
  const base = validateCaptureProject(project);
  if (!base.ok) errors.push(...base.errors);
  if (!canTransition(project.currentStage, record.stage) || record.stage === project.currentStage) {
    errors.push(
      `cannot move from ${project.currentStage} to ${record.stage}; stages advance one step at a time`,
    );
  }
  if (errors.length > 0) return { ok: false, errors, project: null };
  const advanced: CaptureProject = {
    ...project,
    stages: [...project.stages, record],
    currentStage: record.stage,
  };
  const check = validateCaptureProject(advanced);
  return check.ok
    ? { ok: true, errors: [], project: advanced }
    : { ok: false, errors: check.errors, project: null };
}

// ---------------------------------------------------------- quality gates

/**
 * Measured quality of a reconstruction. Each metric is a number or null;
 * null means not measured, and an unmeasured metric fails its gate with
 * that reason instead of passing on a placeholder.
 */
export interface QualityMetrics {
  /** Share of images registered into the reconstruction, 0..1. */
  registeredRatio: number | null;
  /** Mean reprojection error in pixels; lower is better. */
  reprojectionErrorPx: number | null;
  /** Mean observations per 3D point; longer tracks are sturdier. */
  meanTrackLength: number | null;
  /** Share of the capture area covered by the reconstruction, 0..1. */
  coverageRatio: number | null;
}

export interface QualityThresholds {
  minRegisteredRatio: number;
  maxReprojectionErrorPx: number;
  minMeanTrackLength: number;
  minCoverageRatio: number;
}

export const DEFAULT_QUALITY_THRESHOLDS: QualityThresholds = {
  minRegisteredRatio: 0.8,
  maxReprojectionErrorPx: 1.0,
  minMeanTrackLength: 3,
  minCoverageRatio: 0.7,
};

export interface QualityCheck {
  name: keyof QualityMetrics;
  value: number | null;
  threshold: number;
  pass: boolean;
  reason: string;
}

export interface QualityVerdict {
  verdict: "pass" | "fail";
  checks: QualityCheck[];
  /** One reason per failed gate; empty only on a pass. */
  reasons: string[];
}

export function evaluateQuality(
  metrics: QualityMetrics,
  thresholds: QualityThresholds = DEFAULT_QUALITY_THRESHOLDS,
): QualityVerdict {
  const specs: Array<{
    name: keyof QualityMetrics;
    threshold: number;
    ok: (v: number) => boolean;
    describe: (v: number) => string;
  }> = [
    {
      name: "registeredRatio",
      threshold: thresholds.minRegisteredRatio,
      ok: (v) => v >= thresholds.minRegisteredRatio && v <= 1,
      describe: (v) => `registered ratio ${v} is below ${thresholds.minRegisteredRatio}`,
    },
    {
      name: "reprojectionErrorPx",
      threshold: thresholds.maxReprojectionErrorPx,
      ok: (v) => v >= 0 && v <= thresholds.maxReprojectionErrorPx,
      describe: (v) =>
        `reprojection error ${v}px is above ${thresholds.maxReprojectionErrorPx}px`,
    },
    {
      name: "meanTrackLength",
      threshold: thresholds.minMeanTrackLength,
      ok: (v) => v >= thresholds.minMeanTrackLength,
      describe: (v) => `mean track length ${v} is below ${thresholds.minMeanTrackLength}`,
    },
    {
      name: "coverageRatio",
      threshold: thresholds.minCoverageRatio,
      ok: (v) => v >= thresholds.minCoverageRatio && v <= 1,
      describe: (v) => `coverage ratio ${v} is below ${thresholds.minCoverageRatio}`,
    },
  ];
  const checks: QualityCheck[] = specs.map((spec) => {
    const value = metrics[spec.name];
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return {
        name: spec.name,
        value: null,
        threshold: spec.threshold,
        pass: false,
        reason: `${spec.name} was not measured (missing, not zero)`,
      };
    }
    const pass = spec.ok(value);
    return {
      name: spec.name,
      value,
      threshold: spec.threshold,
      pass,
      reason: pass ? `${spec.name} meets its gate` : spec.describe(value),
    };
  });
  const reasons = checks.filter((c) => !c.pass).map((c) => c.reason);
  return { verdict: reasons.length === 0 ? "pass" : "fail", checks, reasons };
}

// ------------------------------------------- memory prediction and solver

export interface MemoryInputs {
  images: number;
  featuresPerImage: number;
  points: number;
}

export type SolverChoice = "dense-schur" | "iterative-pcg";

/** Above this predicted dense peak, plan the iterative solver instead. */
export const DENSE_SOLVER_PEAK_LIMIT_BYTES = 512 * 1024 * 1024;

// Per-unit byte costs are planning constants, stated here so the estimate
// can be audited and recalibrated against a real run. They are inputs to
// the estimate, not measurements.
const BYTES_PER_FEATURE = 160; // descriptor, keypoint and match bookkeeping
const BYTES_PER_POINT = 96; // position, colour and track bookkeeping
const BYTES_PER_CAMERA = 512; // intrinsics, pose and covariance scratch
const CAMERA_PARAMS = 9; // pose (6) plus focal and distortion terms (3)
const BYTES_PER_DOUBLE = 8;

export interface MemoryPrediction {
  kind: "estimate";
  /** Names of every input the figure was worked out from. */
  inputs: string[];
  inputValues: MemoryInputs & { denseSolverPeakLimitBytes: number };
  /**
   * Predicted peak bytes if the dense Schur-complement solver runs.
   * Monotonic in every input, so a bigger capture never predicts less.
   */
  predictedPeakBytes: number;
  solver: SolverChoice;
  solverReason: string;
  /** Predicted peak under the chosen solver; also an estimate. */
  chosenSolverPeakBytes: number;
  breakdownBytes: {
    features: number;
    points: number;
    cameras: number;
    denseCameraBlock: number;
  };
}

/**
 * Predict peak memory before allocating anything. The dense camera block
 * grows with the square of the image count, which is exactly how a
 * browser bundle-adjustment run dies; when the predicted dense peak
 * passes the limit, the plan switches to iterative PCG, whose working
 * set grows linearly instead.
 */
export function predictPeakMemory(
  input: MemoryInputs,
  denseSolverPeakLimitBytes: number = DENSE_SOLVER_PEAK_LIMIT_BYTES,
): MemoryPrediction {
  for (const [name, value] of Object.entries(input)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${name} must be a finite number of 0 or more`);
    }
  }
  const features = input.images * input.featuresPerImage * BYTES_PER_FEATURE;
  const points = input.points * BYTES_PER_POINT;
  const cameras = input.images * BYTES_PER_CAMERA;
  const cameraBlockSide = input.images * CAMERA_PARAMS;
  const denseCameraBlock = cameraBlockSide * cameraBlockSide * BYTES_PER_DOUBLE;
  const predictedPeakBytes = features + points + cameras + denseCameraBlock;
  // PCG keeps a handful of camera-sized vectors, not the dense block.
  const pcgWorkingSet = cameraBlockSide * BYTES_PER_DOUBLE * 8;
  const solver: SolverChoice =
    predictedPeakBytes > denseSolverPeakLimitBytes ? "iterative-pcg" : "dense-schur";
  return {
    kind: "estimate",
    inputs: [
      "images",
      "featuresPerImage",
      "points",
      "bytesPerFeature",
      "bytesPerPoint",
      "bytesPerCamera",
      "cameraParams",
      "denseSolverPeakLimitBytes",
    ],
    inputValues: { ...input, denseSolverPeakLimitBytes },
    predictedPeakBytes,
    solver,
    solverReason:
      solver === "iterative-pcg"
        ? `predicted dense peak ${predictedPeakBytes} bytes passes the ${denseSolverPeakLimitBytes} byte limit; iterative PCG avoids the dense camera block`
        : `predicted dense peak ${predictedPeakBytes} bytes fits the ${denseSolverPeakLimitBytes} byte limit; dense Schur is the simpler exact solve`,
    chosenSolverPeakBytes:
      solver === "iterative-pcg"
        ? features + points + cameras + pcgWorkingSet
        : predictedPeakBytes,
    breakdownBytes: { features, points, cameras, denseCameraBlock },
  };
}

// ------------------------------------------------------- browser capability

/** What the browser actually offers, probed by the caller. */
export interface BrowserCapability {
  webgpu: boolean;
  wasm: boolean;
  workers: boolean;
}

export interface CaptureRunPlan {
  supported: boolean;
  /** Honest unsupported reason, or null when supported. */
  unsupportedReason: string | null;
  execution: "webgpu" | "wasm-workers" | null;
  solver: SolverChoice | null;
  /** Capture data stays on the device; the plan never uploads it. */
  localFirstNoUpload: true;
  memory: MemoryPrediction;
}

/**
 * Plan a local browser run, or say plainly why this browser cannot.
 * WASM plus workers are the floor (matching and solving off the main
 * thread); WebGPU is an accelerator, not a requirement.
 */
export function planCaptureRun(
  capability: BrowserCapability,
  memoryInput: MemoryInputs,
  denseSolverPeakLimitBytes: number = DENSE_SOLVER_PEAK_LIMIT_BYTES,
): CaptureRunPlan {
  const memory = predictPeakMemory(memoryInput, denseSolverPeakLimitBytes);
  const missing: string[] = [];
  if (!capability.wasm) missing.push("WebAssembly");
  if (!capability.workers) missing.push("Web Workers");
  if (missing.length > 0) {
    return {
      supported: false,
      unsupportedReason: `this browser lacks ${missing.join(" and ")}; local capture cannot run here and no upload fallback is offered`,
      execution: null,
      solver: null,
      localFirstNoUpload: true,
      memory,
    };
  }
  return {
    supported: true,
    unsupportedReason: null,
    execution: capability.webgpu ? "webgpu" : "wasm-workers",
    solver: memory.solver,
    localFirstNoUpload: true,
    memory,
  };
}

// ------------------------------------------------------------ export gate

export const EXPORT_TARGETS = [
  "ply",
  "las",
  "copc",
  "gltf",
  "3d-tiles",
  "dem-geotiff",
  "orthophoto",
  "colmap",
  "transforms-json",
] as const;
export type ExportTarget = (typeof EXPORT_TARGETS)[number];

/** Every export carries where it came from. All four fields required. */
export interface ExportProvenance {
  source: string;
  tool: string;
  /** Named licence of the producing tool or asset, as an SPDX-style id. */
  license: string;
  /** ISO calendar date the export was produced. */
  date: string;
}

export type ArtifactKind = "code" | "weights" | "asset";

export interface LicenseGateInput {
  artifactKind: ArtifactKind;
  /** Named licence, SPDX-style where one exists. */
  license: string;
  /** True when third-party code would be copied into this repository. */
  vendored?: boolean;
}

export interface LicenseGateVerdict {
  allowed: boolean;
  reasons: string[];
}

function isGpl(license: string): boolean {
  return /\b(A?GPL|LGPL)-?\d/i.test(license) || /general public license/i.test(license);
}

function isNonCommercial(license: string): boolean {
  return /noncommercial|non-commercial|\bCC-BY-NC\b|[- ]NC[- ]/i.test(license);
}

function isKnownPermissive(license: string): boolean {
  return /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|Zlib|CC0-1\.0|Unlicense)$/i.test(
    license.trim(),
  );
}

/**
 * Licence gate for anything entering the project or leaving as an export.
 *
 * - Vendoring GPL code is rejected: concepts may be learned from a GPL
 *   tool, its code may not be copied, linked or vendored here.
 * - Non-commercial weights are rejected: a model whose licence forbids
 *   commercial use cannot ship in the pipeline.
 * - An asset produced by running a GPL tool is allowed, with provenance:
 *   the tool's licence governs the tool, and the export records which
 *   tool and licence produced it.
 * - MIT and other named permissive licences are allowed.
 * - An unnamed or unrecognised licence is rejected as missing, not
 *   waved through.
 */
export function evaluateLicenseGate(input: LicenseGateInput): LicenseGateVerdict {
  const license = (input.license ?? "").trim();
  if (!license) {
    return { allowed: false, reasons: ["licence is missing; unnamed terms are not assumed permissive"] };
  }
  if (isNonCommercial(license) && input.artifactKind === "weights") {
    return {
      allowed: false,
      reasons: [`non-commercial weights under ${license} cannot ship in this pipeline`],
    };
  }
  if (isGpl(license)) {
    if (input.artifactKind === "code" && input.vendored) {
      return {
        allowed: false,
        reasons: [`vendoring ${license} code is rejected; learn the concept, write original code`],
      };
    }
    if (input.artifactKind === "asset") {
      return {
        allowed: true,
        reasons: [`asset produced by a ${license} tool is allowed with provenance naming tool and licence`],
      };
    }
    return {
      allowed: false,
      reasons: [`${license} ${input.artifactKind} is not accepted here without a separate decision`],
    };
  }
  if (isKnownPermissive(license)) {
    return { allowed: true, reasons: [`${license} is a named permissive licence`] };
  }
  if (isNonCommercial(license)) {
    return {
      allowed: false,
      reasons: [`non-commercial terms under ${license} are not accepted for ${input.artifactKind}`],
    };
  }
  return {
    allowed: false,
    reasons: [`licence ${license} is not recognised; name it in the gate before relying on it`],
  };
}

export interface ExportRequest {
  target: ExportTarget;
  provenance: ExportProvenance;
  /** What is being exported; exports are assets unless stated otherwise. */
  artifactKind?: ArtifactKind;
  vendored?: boolean;
}

export function validateExport(request: ExportRequest): ValidationResult {
  const errors: string[] = [];
  if (!EXPORT_TARGETS.includes(request.target)) {
    errors.push(`export target is not supported: ${String(request.target)}`);
  }
  const p = request.provenance;
  if (!p || typeof p !== "object") {
    errors.push("export provenance is missing; source, tool, licence and date are required");
  } else {
    if (!nonEmpty(p.source)) errors.push("provenance.source is missing");
    if (!nonEmpty(p.tool)) errors.push("provenance.tool is missing");
    if (!nonEmpty(p.license)) errors.push("provenance.license is missing; licences are named");
    if (!nonEmpty(p.date) || Number.isNaN(Date.parse(p.date))) {
      errors.push("provenance.date must be a real calendar date");
    }
  }
  if (p && nonEmpty(p.license)) {
    const gate = evaluateLicenseGate({
      artifactKind: request.artifactKind ?? "asset",
      license: p.license,
      vendored: request.vendored,
    });
    if (!gate.allowed) errors.push(...gate.reasons);
  }
  return { ok: errors.length === 0, errors };
}
