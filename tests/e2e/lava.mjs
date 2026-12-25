// The workflow of docs/lava-material.md through real input, for the smoke test and the visual parity harness
// (tools/blender-reference/ui-shots.py builds the same in Blender).
import assert from "node:assert/strict";

// The cube deleted, a UV Sphere added, Subdivision Surface and Displace with a new Clouds texture; the Properties
// editor left on the Texture tab.
export async function displacedSphere(app) {
  await app.click();
  await app.page.keyboard.press("x");
  await app.frame().getByRole("menuitem", { name: "Delete" }).click();
  await app.hover();
  await app.page.keyboard.press("Shift+A");
  await app.frame().getByRole("menuitem", { name: "Mesh", exact: true }).click();
  await app.frame().getByRole("menuitem", { name: "UV Sphere" }).click();
  await app.until((b) => b.world.scene.getMeshByName("Sphere"));
  await app.locator('[role="tab"][aria-label="Modifiers"]').click();
  for (const [category, name] of [["Generate", "Subdivision Surface"], ["Deform", "Displace"]]) {
    await app.frame().getByRole("button", { name: "Add Modifier" }).click();
    await app.frame().getByRole("menuitem", { name: category }).hover();
    await app.frame().getByRole("menuitem", { name }).click();
  }
  await app.frame().locator('section[data-blender="MOD_PT_Displace"]').getByRole("button", { name: "New" }).click();
  await app.locator('[role="tab"][aria-label="Texture"]').click();
  await app.frame().getByRole("button", { name: "Image or Movie" }).click();
  await app.frame().getByRole("menuitem", { name: "Clouds" }).click();
  // Main's Tex is the texture (Blender's texture.new made it); its Type button shows what RNA reads.
  await app.frame().getByRole("button", { name: "Clouds" }).waitFor();
}

// The Shading workspace, a new material, and the lava nodes added with Shift A and linked by dragging: Texture Coordinate's
// Object into two 4D Noise Textures, the first through a Color Ramp (black at 0.5 to orange) into Principled BSDF's
// Emission Color and Strength, the second (Detail 8) through Bump into its Normal; a dark Base Color.
export async function lavaMaterial(app) {
  await app.page.click('[data-workspace="shading"]');
  await app.until((b) => b.views.input.state.shading === "material");
  await app.locator('.dock-heading [data-blender="material.new"]').click();
  const nodes = (idname) => app.frame().locator(`[data-node="${idname}"]`);
  await nodes("ShaderNodeOutputMaterial").waitFor();
  const box = await app.frame().locator(".bl-node-editor").boundingBox();
  // Shift A over the editor, typed to search, Enter for the best match; a click places the node.
  const add = async (name, fx, fy) => {
    const at = [box.x + box.width * fx, box.y + box.height * fy];
    const count = await app.frame().locator("[data-node]").count();
    await app.page.mouse.move(...at);
    await app.page.keyboard.press("Shift+A");
    await app.frame().locator(".bl-menu").waitFor();
    await app.page.keyboard.type(name);
    await app.frame().locator(".bl-menu.searching").getByRole("menuitem", { name }).first().waitFor();
    await app.page.keyboard.press("Enter");
    // The new node follows the mouse until a click places it; a click before it exists would be lost.
    await app.frame().locator("[data-node]").nth(count).waitFor();
    await app.settled();
    await app.page.mouse.move(at[0] + 4, at[1] + 4);
    await app.page.mouse.click(at[0] + 4, at[1] + 4);
    await app.settled();
  };
  // The new material's nodes dragged aside by the middle button, for room at their left (away from the edge, which pans).
  await app.page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await app.page.mouse.down({ button: "middle" });
  await app.page.mouse.move(box.x + box.width * 0.36, box.y + box.height * 0.1, { steps: 4 });
  await app.page.mouse.up({ button: "middle" });
  await app.settled();
  await add("Texture Coordinate", 0.1, 0.2);
  await add("Noise Texture", 0.2, 0.05);
  await add("Color Ramp", 0.33, 0.05);
  await add("Noise Texture", 0.2, 0.55);
  await add("Bump", 0.33, 0.6);
  const socket = (node, side, id) => node.locator(`[data-socket="${side}:${id}"]`);
  const link = async (from, output, to, input) => {
    const a = await socket(from, "out", output).boundingBox(), b = await socket(to, "in", input).boundingBox();
    await app.page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await app.page.mouse.down();
    await app.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await app.page.mouse.up();
  };
  const [coord, ramp, bump, principled] = ["ShaderNodeTexCoord", "ShaderNodeValToRGB", "ShaderNodeBump", "ShaderNodeBsdfPrincipled"].map(nodes);
  const [noise, detail] = [nodes("ShaderNodeTexNoise").first(), nodes("ShaderNodeTexNoise").last()];
  for (const node of [noise, detail]) {
    await node.getByRole("button", { name: "3D" }).click();
    await app.frame().getByRole("menuitem", { name: "4D" }).click();
  }
  // A click on a number field types its value.
  await detail.getByRole("spinbutton", { name: /^Detail/ }).click();
  await detail.locator("input:not([type])").fill("8");
  await app.page.keyboard.press("Enter");
  // The Principled's Emission panel is closed, as Blender makes the node.
  const panel = await principled.getByText("Emission", { exact: true }).boundingBox();
  await app.page.mouse.click(panel.x + 5, panel.y + panel.height / 2);
  await socket(principled, "in", "Emission Color").waitFor({ state: "attached" });
  await link(coord, "Object", noise, "Vector");
  await link(coord, "Object", detail, "Vector");
  await link(noise, "Fac", ramp, "Fac");
  await link(ramp, "Color", principled, "Emission Color");
  await link(noise, "Fac", principled, "Emission Strength");
  await link(detail, "Fac", bump, "Height");
  await link(bump, "Normal", principled, "Normal");
  // The ramp's white stop, picked on the band, made orange.
  const band = await ramp.locator('[data-widget="color-ramp"]').boundingBox();
  await app.page.mouse.click(band.x + band.width - 3, band.y + band.height / 2);
  // The widget shows the stop picked: its position.
  await ramp.getByRole("spinbutton", { name: /^Pos/ }).filter({ hasText: "1.000" }).waitFor({ timeout: 5000 });
  await ramp.locator('input[type="color"]').fill("#ff6000");
  // Cracks: the black stop moved to the middle, and a dark surface around them.
  await app.page.mouse.click(band.x + 3, band.y + band.height / 2);
  await ramp.getByRole("spinbutton", { name: /^Pos/ }).click();
  await ramp.locator("input:not([type])").fill("0.5");
  await app.page.keyboard.press("Enter");
  await principled.locator('input[type="color"]').first().fill("#0a0a0a");
  // The material as the input built it, so a step whose input missed fails here.
  await app.settled();
  const built = await app.bylonder((b) => {
    const blocks = b.world.scene.getMeshByName("Sphere").material.attachedBlocks, of = (name) => blocks.find((block) => block.getClassName() === name);
    const round = (color) => color.slice(0, 3).map((c) => Math.round(c * 100) / 100);
    return {
      links: blocks.flatMap((block) => block.inputs.filter((i) => i.connectedPoint && block.declared?.(i.name))).length,
      noise: blocks.filter((block) => block.getClassName() === "ShaderNodeTexNoise").map((n) => [n.properties.noise_dimensions, n.values.Detail]),
      ramp: of("ShaderNodeValToRGB").properties.color_ramp.elements.map((e) => [e.position, round(e.color)]),
      base: round(of("ShaderNodeBsdfPrincipled").values["Base Color"]),
    };
  });
  assert.deepEqual(built, { links: 8, noise: [["4D", 2], ["4D", 8]], ramp: [[0.5, [0, 0, 0]], [1, [1, 0.12, 0]]], base: [0, 0, 0] }, "the lava material");
}
