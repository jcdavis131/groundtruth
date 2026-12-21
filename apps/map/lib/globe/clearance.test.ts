import { it, expect } from "vitest";
import { buildTrafficWorld, type MidtownScene } from "./traffic";

it("excludes planar paths through walls and keeps nearby one-way streets", () => {
  const scene: MidtownScene = {
    origin:{lon:0,lat:0},
    roads: [
      {coordinates:[[-0.0002,0],[0.0002,0]],oneway:"forward"},
      {coordinates:[[-0.0002,0.0001],[0.0002,0.0001]],oneway:"forward"}
    ],
    buildings:[{rings:[[[-0.00001,-0.00001],[0.00001,-0.00001],
      [0.00001,0.00001],[-0.00001,0.00001],[-0.00001,-0.00001]]]}]
  };
  const { graph } = buildTrafficWorld(scene);
  expect(graph.nodes.map(n=>n.edges.length)).toEqual([0,0,1,0]);
});
