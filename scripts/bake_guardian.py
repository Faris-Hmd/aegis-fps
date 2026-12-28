#!/usr/bin/env python3
"""
Headless Blender Cycles CPU Lightmap Baker for Halo 3 Guardian (aegis-fps).

Usage once Blender is installed:
    blender --background --python /home/faris/PROJECTS/aegis-fps/scripts/bake_guardian.py

Optional environment overrides:
    BAKE_RES=1024        # 1024 (~3-6 min on i7-11700) or 2048 (~10-18 min)
    BAKE_SAMPLES=48      # 32..64 samples with OpenImageDenoise

What it bakes:
    - Real diffuse indirect + direct bounce light from EVERY walkway LED strip
      (railings_a, braces_side, floor_trim_strip), doorway (int_light_warm),
      ceiling spotlight (hall_panel), grav-lift (light_circle_lift),
      treehangers, and the Halo 3 skya[5146] turquoise sky dome.
    - Saves:
        public/assets/maps/guardian_lightmap.png
        public/assets/maps/guardian_lightmapped.glb
"""

import os
import sys
import math
import bpy
from mathutils import Vector

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
ROOT_DIR = "/home/faris/PROJECTS/aegis-fps/public/assets/maps"
INPUT_GLB = os.path.join(ROOT_DIR, "guardian_full.glb")
OUT_PNG = os.path.join(ROOT_DIR, "guardian_lightmap.png")
OUT_GLB = os.path.join(ROOT_DIR, "guardian_lightmapped.glb")

BAKE_RES = int(os.environ.get("BAKE_RES", "1024"))
BAKE_SAMPLES = int(os.environ.get("BAKE_SAMPLES", "48"))

# Halo 3 Guardian emissive shaders -> Cycles Emission strength (linear RGB)
EMISSIVE_PROFILES = {
    "guardian_railings_a":                   ((0.55, 0.92, 1.00), 16.0, False),
    "guardian_braces_side":                  ((0.45, 0.86, 1.00),  7.5, False),
    "guardian_floor_trim_strip":             ((0.38, 0.82, 0.96),  2.4, True),
    "guardian_int_light_warm":               ((1.00, 0.68, 0.25), 14.0, False),
    "light_circle_lift":                     ((0.14, 0.68, 1.00), 12.0, False),
    "guardian_treehanger_illum":             ((0.55, 0.88, 1.00),  4.5, False),
    "guardian_treehanger_side":              ((0.45, 0.82, 0.98),  2.5, False),
    "guardian_centerplatform_metalunderglass": ((0.25, 0.78, 1.00), 6.0, False),
    "cit_ringplatform_light":                ((0.35, 0.84, 1.00),  4.0, False),
    "guardian_braces_light":                 ((0.35, 0.84, 1.00),  4.5, False),
    "guardian_mancannon_trim":               ((0.20, 0.74, 1.00),  2.2, True),
}

# Exact world-space practicals (unscaled GLB coordinates)
WARM_DOORWAYS = [
    (-27.46, 57.47, 40.25, 220.0),
    (-25.65, 57.16, 24.00, 200.0),
    (-23.15, 59.31, 60.73, 260.0),
    ( -5.38, 62.55, 61.36, 220.0),
    (-34.62, 49.11, 30.30, 180.0),
    ( 31.42, 57.84, 30.87, 240.0),
]

GRAV_LIFTS = [
    (-34.46, 49.4, 30.49, 420.0),
    ( -3.65, 52.2, -0.56, 480.0),
    ( 12.17, 53.4, 59.54, 450.0),
]

CORE_LIGHT = (4.99, 53.2, 30.49, 240.0)


def gltf_to_blender(x, y, z):
    """glTF (Y-up) -> Blender (Z-up): (x, -z, y)."""
    return (x, -z, y)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def configure_cycles(scene):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = BAKE_SAMPLES
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.03
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 1
    scene.cycles.sample_clamp_direct = 12.0
    scene.cycles.sample_clamp_indirect = 6.0


def setup_guardian_world(scene):
    world = bpy.data.worlds.new("GuardianSky")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 1.65

    texcoord = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.04, 0.36, 0.30, 1.0)   # Luminous turquoise-mint horizon
    e1 = ramp.color_ramp.elements.new(0.45)
    e1.color = (0.025, 0.19, 0.17, 1.0)                           # Mid teal canopy
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = (0.015, 0.09, 0.085, 1.0) # Zenith

    nt.links.new(texcoord.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_lights(scene):
    # Filtered canopy sun light (skya[5146] high angle)
    sun_data = bpy.data.lights.new("GuardianSun", type="SUN")
    sun_data.energy = 2.6
    sun_data.color = (0.85, 0.95, 0.89)
    sun_data.angle = math.radians(6.0)
    sun_obj = bpy.data.objects.new("GuardianSun", sun_data)
    sun_obj.rotation_euler = (math.radians(34), math.radians(18), math.radians(-32))
    scene.collection.objects.link(sun_obj)

    # 6 Warm amber-gold doorway point lights
    for i, (x, y, z, power) in enumerate(WARM_DOORWAYS):
        ld = bpy.data.lights.new(f"WarmDoor_{i}", type="POINT")
        ld.energy = power
        ld.color = (1.0, 0.72, 0.34)
        ld.shadow_soft_size = 0.8
        lo = bpy.data.objects.new(f"WarmDoor_{i}", ld)
        lo.location = gltf_to_blender(x, y, z)
        scene.collection.objects.link(lo)

    # 3 Electric cobalt-cyan grav-lift lights
    for i, (x, y, z, power) in enumerate(GRAV_LIFTS):
        ld = bpy.data.lights.new(f"GravLift_{i}", type="POINT")
        ld.energy = power
        ld.color = (0.18, 0.72, 1.0)
        ld.shadow_soft_size = 1.4
        lo = bpy.data.objects.new(f"GravLift_{i}", ld)
        lo.location = gltf_to_blender(x, y, z)
        scene.collection.objects.link(lo)

    # Top Mid under-glass cyan core light
    cx, cy, cz, cp = CORE_LIGHT
    ld = bpy.data.lights.new("TopMidCore", type="POINT")
    ld.energy = cp
    ld.color = (0.45, 0.88, 1.0)
    ld.shadow_soft_size = 1.8
    lo = bpy.data.objects.new("TopMidCore", ld)
    lo.location = gltf_to_blender(cx, cy, cz)
    scene.collection.objects.link(lo)


def boost_emissive_materials():
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        name = mat.name.lower()
        prof = EMISSIVE_PROFILES.get(name)
        if not prof:
            continue
        col, strength, force_no_map = prof
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        em_color_in = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        em_str_in = bsdf.inputs.get("Emission Strength")
        if em_color_in is not None:
            if not em_color_in.is_linked or force_no_map:
                em_color_in.default_value = (*col, 1.0)
        if em_str_in is not None:
            em_str_in.default_value = strength
        print(f"[bake] Boosted emission on {mat.name}: strength={strength}")


def collect_bake_meshes():
    bake_objs = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mats = [m.name.lower() for m in obj.data.materials if m]
        # Skip ONLY objects where EVERY material is transparent glass
        if mats and all("glass" in n and "underglass" not in n for n in mats):
            obj.visible_shadow = False
            continue
        bake_objs.append(obj)
    return bake_objs


def create_lightmap_uvs_and_image(bake_objs):
    lm_img = bpy.data.images.new(
        name="GuardianLightmap",
        width=BAKE_RES,
        height=BAKE_RES,
        alpha=False,
        float_buffer=False,
    )
    lm_img.colorspace_settings.name = "Linear Rec.709" if "Linear Rec.709" in [
        i.identifier for i in lm_img.colorspace_settings.bl_rna.properties["name"].enum_items
    ] else "Non-Color"

    # Add second UV layer ("LightmapUV") on every bake object
    for obj in bake_objs:
        mesh = obj.data
        if "LightmapUV" not in mesh.uv_layers:
            mesh.uv_layers.new(name="LightmapUV")
        mesh.uv_layers.active = mesh.uv_layers["LightmapUV"]
        mesh.uv_layers["LightmapUV"].active_render = False

    # Select all bake objects together so Smart UV Project packs them into ONE shared atlas
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bake_objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = bake_objs[0]

    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0005, scale_to_bounds=True)
    try:
        bpy.ops.uv.pack_islands(rotate=True, margin=0.0008)
    except Exception:
        pass
    bpy.ops.object.mode_set(mode="OBJECT")

    # Insert an active (unlinked) Image Texture node pointing to lm_img in every material
    used_mats = set()
    for obj in bake_objs:
        for slot in obj.material_slots:
            if slot.material and slot.material.use_nodes:
                used_mats.add(slot.material)

    for mat in used_mats:
        nt = mat.node_tree
        for n in nt.nodes:
            n.select = False
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.name = "__BAKE_LIGHTMAP_TARGET__"
        tex_node.image = lm_img
        tex_node.select = True
        nt.nodes.active = tex_node

    return lm_img


def run_bake(scene, bake_objs, lm_img):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bake_objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = bake_objs[0]

    # Bake pure irradiance (Direct + Indirect diffuse, WITHOUT albedo color)
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_color = False
    scene.render.bake.margin = 10
    scene.render.bake.use_clear = True
    scene.render.bake.target = "IMAGE_TEXTURES"

    print(f"[bake] Starting Cycles CPU DIFFUSE lightmap bake ({BAKE_RES}x{BAKE_RES}, {BAKE_SAMPLES} samples)...")
    bpy.ops.object.bake(type="DIFFUSE")

    lm_img.filepath_raw = OUT_PNG
    lm_img.file_format = "PNG"
    lm_img.save()
    print(f"[bake] Saved lightmap texture -> {OUT_PNG}")


def attach_lightmap_and_export(bake_objs, lm_img):
    # Clean up temporary unlinked nodes and export with UV2 preserved
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        nt = mat.node_tree
        temp = nt.nodes.get("__BAKE_LIGHTMAP_TARGET__")
        if temp:
            nt.nodes.remove(temp)

    # Restore primary UV layer as active_render for albedo/normal maps
    for obj in bake_objs:
        mesh = obj.data
        if len(mesh.uv_layers) >= 1:
            mesh.uv_layers[0].active_render = True
            mesh.uv_layers.active = mesh.uv_layers[0]

    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    print(f"[bake] Exported lightmapped GLB -> {OUT_GLB}")


def main():
    if not os.path.exists(INPUT_GLB):
        print(f"ERROR: Input GLB not found: {INPUT_GLB}", file=sys.stderr)
        sys.exit(1)

    clear_scene()
    scene = bpy.context.scene
    configure_cycles(scene)
    setup_guardian_world(scene)

    print(f"[bake] Importing {INPUT_GLB}...")
    bpy.ops.import_scene.gltf(filepath=INPUT_GLB)

    boost_emissive_materials()
    setup_lights(scene)
    bake_objs = collect_bake_meshes()
    print(f"[bake] Found {len(bake_objs)} opaque meshes to bake.")

    lm_img = create_lightmap_uvs_and_image(bake_objs)
    run_bake(scene, bake_objs, lm_img)
    attach_lightmap_and_export(bake_objs, lm_img)
    print("[bake] DONE!")


if __name__ == "__main__":
    main()
