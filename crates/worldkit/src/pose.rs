//! Skeletal pose kernel, in the spirit of ozz-animation: a joint
//! hierarchy, local-space poses (translation / rotation / scale per
//! joint), weighted pose blending with quaternion slerp, two-pose
//! crossfade, sampling between keyframe poses, and forward kinematics
//! to model-space matrices. Clean-room: no IK, no compression, no
//! skinning here — those sit on top of these matrices.

use crate::math::{Mat34, Quat, Vec3};

#[derive(Clone, Debug)]
pub struct Joint {
    pub name: String,
    /// Parent joint index, or None for a root. Parents must come before
    /// children in the skeleton's joint list (validated at build).
    pub parent: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct Skeleton {
    pub joints: Vec<Joint>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SkeletonError {
    ParentAfterChild { joint: usize, parent: usize },
    BadParent { joint: usize, parent: usize },
    Empty,
}

impl Skeleton {
    pub fn build(joints: Vec<Joint>) -> Result<Self, SkeletonError> {
        if joints.is_empty() {
            return Err(SkeletonError::Empty);
        }
        for (i, joint) in joints.iter().enumerate() {
            if let Some(p) = joint.parent {
                if p >= joints.len() {
                    return Err(SkeletonError::BadParent {
                        joint: i,
                        parent: p,
                    });
                }
                if p >= i {
                    return Err(SkeletonError::ParentAfterChild {
                        joint: i,
                        parent: p,
                    });
                }
            }
        }
        Ok(Self { joints })
    }
    pub fn joint_count(&self) -> usize {
        self.joints.len()
    }
    pub fn find(&self, name: &str) -> Option<usize> {
        self.joints.iter().position(|j| j.name == name)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct JointTransform {
    pub translation: Vec3,
    pub rotation: Quat,
    pub scale: Vec3,
}

impl Default for JointTransform {
    fn default() -> Self {
        Self {
            translation: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            scale: Vec3::new(1.0, 1.0, 1.0),
        }
    }
}

impl JointTransform {
    pub fn lerp(self, o: Self, t: f32) -> Self {
        Self {
            translation: self.translation.lerp(o.translation, t),
            rotation: self.rotation.slerp(o.rotation, t),
            scale: self.scale.lerp(o.scale, t),
        }
    }
    pub fn to_mat34(self) -> Mat34 {
        Mat34::from_trs(self.translation, self.rotation, self.scale)
    }
}

/// Local-space pose: one transform per joint.
#[derive(Clone, Debug)]
pub struct Pose {
    pub locals: Vec<JointTransform>,
}

impl Pose {
    pub fn identity(joint_count: usize) -> Self {
        Self {
            locals: vec![JointTransform::default(); joint_count],
        }
    }

    /// Crossfade two poses; t = 0 gives `a`, t = 1 gives `b`.
    /// Mismatched joint counts blend over the shorter and keep the
    /// longer pose's extra joints from `a` (never panics, never invents).
    pub fn blend(a: &Pose, b: &Pose, t: f32) -> Pose {
        let t = t.clamp(0.0, 1.0);
        let mut locals = a.locals.clone();
        for (i, slot) in locals.iter_mut().enumerate() {
            if let Some(other) = b.locals.get(i) {
                *slot = slot.lerp(*other, t);
            }
        }
        Pose { locals }
    }

    /// Weighted blend of N poses (additive-layer style weights,
    /// normalized). Rotations blend by successive slerp toward each
    /// pose with its share of the remaining weight — an approximation
    /// of n-way slerp that is exact for two poses.
    pub fn blend_weighted(poses: &[(&Pose, f32)]) -> Option<Pose> {
        let total: f32 = poses.iter().map(|(_, w)| w.max(0.0)).sum();
        if poses.is_empty() || total <= 1e-9 {
            return None;
        }
        let mut acc = poses[0].0.clone();
        let mut acc_weight = poses[0].1.max(0.0);
        for (pose, weight) in &poses[1..] {
            let w = weight.max(0.0);
            if w <= 0.0 {
                continue;
            }
            let t = w / (acc_weight + w);
            acc = Pose::blend(&acc, pose, t);
            acc_weight += w;
        }
        Some(acc)
    }
}

/// A keyframed clip: poses at times, sampled with interpolation.
/// Times must be increasing; sampling clamps outside the range
/// (no looping here — the caller wraps time if it wants a loop).
#[derive(Clone, Debug)]
pub struct Clip {
    pub times: Vec<f32>,
    pub poses: Vec<Pose>,
}

impl Clip {
    pub fn new(times: Vec<f32>, poses: Vec<Pose>) -> Option<Self> {
        if times.is_empty() || times.len() != poses.len() {
            return None;
        }
        if times.windows(2).any(|w| w[1] <= w[0]) {
            return None;
        }
        Some(Self { times, poses })
    }
    pub fn duration(&self) -> f32 {
        *self.times.last().unwrap() - self.times[0]
    }
    pub fn sample(&self, time: f32) -> Pose {
        if time <= self.times[0] {
            return self.poses[0].clone();
        }
        if time >= *self.times.last().unwrap() {
            return self.poses.last().unwrap().clone();
        }
        let seg = self
            .times
            .windows(2)
            .position(|w| time >= w[0] && time <= w[1])
            .unwrap_or(0);
        let (t0, t1) = (self.times[seg], self.times[seg + 1]);
        let t = (time - t0) / (t1 - t0);
        Pose::blend(&self.poses[seg], &self.poses[seg + 1], t)
    }
}

/// Forward kinematics: model-space matrix per joint. Parents precede
/// children (build-validated), so one forward pass suffices.
pub fn forward_kinematics(skeleton: &Skeleton, pose: &Pose) -> Vec<Mat34> {
    let mut model: Vec<Mat34> = Vec::with_capacity(skeleton.joint_count());
    for (i, joint) in skeleton.joints.iter().enumerate() {
        let local = pose.locals.get(i).copied().unwrap_or_default().to_mat34();
        let world = match joint.parent {
            Some(p) => model[p].compose(local),
            None => local,
        };
        model.push(world);
    }
    model
}

/// Model-space joint positions: what a debug draw or IK target reads.
pub fn joint_positions(skeleton: &Skeleton, pose: &Pose) -> Vec<Vec3> {
    forward_kinematics(skeleton, pose)
        .iter()
        .map(|m| m.translation())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arm() -> Skeleton {
        Skeleton::build(vec![
            Joint {
                name: "root".into(),
                parent: None,
            },
            Joint {
                name: "shoulder".into(),
                parent: Some(0),
            },
            Joint {
                name: "elbow".into(),
                parent: Some(1),
            },
            Joint {
                name: "wrist".into(),
                parent: Some(2),
            },
        ])
        .unwrap()
    }

    fn straight_arm() -> Pose {
        let mut pose = Pose::identity(4);
        pose.locals[1].translation = Vec3::new(0.0, 1.5, 0.0);
        pose.locals[2].translation = Vec3::new(1.0, 0.0, 0.0);
        pose.locals[3].translation = Vec3::new(1.0, 0.0, 0.0);
        pose
    }

    #[test]
    fn fk_chains_translations() {
        let skel = arm();
        let pos = joint_positions(&skel, &straight_arm());
        assert_eq!(pos[0], Vec3::ZERO);
        assert_eq!(pos[1], Vec3::new(0.0, 1.5, 0.0));
        assert_eq!(pos[3], Vec3::new(2.0, 1.5, 0.0));
    }

    #[test]
    fn fk_rotation_moves_children() {
        let skel = arm();
        let mut pose = straight_arm();
        // Bend the elbow 90 degrees about Z: forearm points up.
        pose.locals[2].rotation =
            Quat::from_axis_angle(Vec3::new(0.0, 0.0, 1.0), std::f32::consts::FRAC_PI_2);
        let pos = joint_positions(&skel, &pose);
        assert!((pos[3].x - 1.0).abs() < 1e-5, "{pos:?}");
        assert!((pos[3].y - 2.5).abs() < 1e-5, "{pos:?}");
    }

    #[test]
    fn blend_endpoints_and_midpoint() {
        let a = straight_arm();
        let mut b = straight_arm();
        b.locals[2].rotation =
            Quat::from_axis_angle(Vec3::new(0.0, 0.0, 1.0), std::f32::consts::FRAC_PI_2);
        assert_eq!(
            Pose::blend(&a, &b, 0.0).locals[2].rotation,
            a.locals[2].rotation
        );
        let end = Pose::blend(&a, &b, 1.0).locals[2].rotation;
        assert!(end.dot(b.locals[2].rotation).abs() > 0.9999);
        let skel = arm();
        let mid_pos = joint_positions(&skel, &Pose::blend(&a, &b, 0.5));
        // Half-bent wrist sits between straight (2, 1.5) and bent (1, 2.5).
        assert!(mid_pos[3].x > 1.0 && mid_pos[3].x < 2.0);
        assert!(mid_pos[3].y > 1.5 && mid_pos[3].y < 2.5);
    }

    #[test]
    fn weighted_blend_and_clip_sampling() {
        let a = straight_arm();
        let mut b = straight_arm();
        b.locals[0].translation = Vec3::new(10.0, 0.0, 0.0);
        let blended = Pose::blend_weighted(&[(&a, 3.0), (&b, 1.0)]).unwrap();
        assert!((blended.locals[0].translation.x - 2.5).abs() < 1e-5);
        assert!(Pose::blend_weighted(&[]).is_none());
        assert!(Pose::blend_weighted(&[(&a, 0.0)]).is_none());

        let clip = Clip::new(vec![0.0, 2.0], vec![a.clone(), b.clone()]).unwrap();
        assert_eq!(clip.duration(), 2.0);
        assert!((clip.sample(1.0).locals[0].translation.x - 5.0).abs() < 1e-5);
        assert_eq!(clip.sample(-5.0).locals[0].translation.x, 0.0);
        assert_eq!(clip.sample(99.0).locals[0].translation.x, 10.0);
        assert!(Clip::new(vec![1.0, 0.5], vec![a.clone(), b]).is_none());
    }

    #[test]
    fn skeleton_validation() {
        assert_eq!(Skeleton::build(vec![]).err(), Some(SkeletonError::Empty));
        let bad = vec![
            Joint {
                name: "child".into(),
                parent: Some(1),
            },
            Joint {
                name: "root".into(),
                parent: None,
            },
        ];
        assert!(matches!(
            Skeleton::build(bad).err(),
            Some(SkeletonError::ParentAfterChild { .. })
        ));
    }
}
