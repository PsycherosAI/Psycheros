/**
 * BVH → VRM motion driver.
 *
 * Drives the VRM's NORMALIZED humanoid bone nodes directly, per frame —
 * the same approach as the speech-motion-lab player on this exact stack
 * (three 0.180 + three-vrm 3.5.5), rather than AnimationMixer track
 * binding (which does not resolve the normalized rig from vrm.scene and
 * leaves the model still).
 *
 * The pack's BVH bones already use VRM humanoid names, so mapping is
 * identity. VRM 0.x models need X/Z flips (they face -Z); hips position
 * is scaled by the rest-height ratio (also corrects BVH cm → VRM m).
 */

import * as THREE from "three";

export function createBvhDriver(bvh, vrm) {
  const vrm0 = vrm.meta?.metaVersion === "0";
  const humanoid = vrm.humanoid;
  if (!humanoid) return null;
  const hipsNode = humanoid.getNormalizedBoneNode("hips");
  const hipsRest = hipsNode ? hipsNode.position.clone() : null;

  // Hips-height scale from the clip's first hips sample (the BVH rest
  // offset is zero, so the track carries the standing height).
  let bvhHipsY = 0;
  const hipsTrack = bvh.clip.tracks.find((t) => t.name === "hips.position");
  if (hipsTrack && hipsTrack.values.length >= 3) {
    bvhHipsY = hipsTrack.values[1];
  }
  const scale = hipsRest && bvhHipsY > 0.001 ? hipsRest.y / bvhHipsY : 1;

  const parts = [];
  for (const track of bvh.clip.tracks) {
    const dot = track.name.lastIndexOf(".");
    const bone = track.name.slice(0, dot);
    const prop = track.name.slice(dot + 1);
    if (prop !== "quaternion" && prop !== "position") continue;
    const node = humanoid.getNormalizedBoneNode(bone);
    if (!node) continue;
    parts.push({
      node,
      prop,
      isHips: bone === "hips" && prop === "position",
      interp: track.createInterpolant(),
    });
  }
  if (!parts.length) return null;

  const duration = bvh.clip.duration || 1;
  const rigNodes = [...new Set(parts.map((p) => p.node))];

  return {
    duration,
    /** The normalized bones this driver writes (for pose snapshots). */
    nodes() {
      return rigNodes;
    },
    /** Sample the clip at `time` (seconds, looping) onto the rig. */
    update(time) {
      const t = duration > 0 ? ((time % duration) + duration) % duration : 0;
      for (const part of parts) {
        const buf = part.interp.evaluate(t);
        if (part.prop === "quaternion") {
          // VRM0 faces -Z: negate the X/Z components.
          if (vrm0) {
            part.node.quaternion.set(-buf[0], buf[1], -buf[2], buf[3]);
          } else {
            part.node.quaternion.set(buf[0], buf[1], buf[2], buf[3]);
          }
        } else if (part.isHips) {
          const x = (vrm0 ? -buf[0] : buf[0]) * scale;
          const y = buf[1] * scale;
          const z = (vrm0 ? -buf[2] : buf[2]) * scale;
          part.node.position.set(x, y, z);
        }
      }
    },
  };
}
