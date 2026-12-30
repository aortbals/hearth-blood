"""Renders logo.png from logo.svg. Run from the repository, with Blender 5.1:

    blender -b --factory-startup -P docs/logo.py
"""
import re
from pathlib import Path

import bpy
from mathutils import Vector

HERE = Path(__file__).resolve().parent
COLORS = re.findall(r'fill="(#[0-9a-f]{6})"', (HERE / "logo.svg").read_text())


def linear(color):
    parts = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in parts] + [1]


def area_light(location, size, energy):
    light = bpy.data.lights.new("light", "AREA")
    light.size, light.energy = size, energy
    lamp = bpy.data.objects.new("light", light)
    lamp.location = location
    lamp.rotation_euler = (-Vector(location)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(lamp)


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.preferences.addon_enable(module="io_curve_svg")
bpy.ops.import_curve.svg(filepath=str(HERE / "logo.svg"))
scene = bpy.context.scene
shapes = [o for o in bpy.data.objects if o.type == "CURVE"]

# The first shape is the tile. Scale everything so it spans -1 to 1.
tile = [p.co for s in shapes[0].data.splines for p in s.bezier_points]
left, bottom = min(p.x for p in tile), min(p.y for p in tile)
scale = 2 / (max(p.x for p in tile) - left)

top = 0
for i, (shape, color) in enumerate(zip(shapes, COLORS, strict=True)):
    curve = shape.data
    for point in (p for s in curve.splines for p in s.bezier_points):
        co, a, b = [((v.x - left) * scale - 1, (v.y - bottom) * scale - 1, 0) for v in (point.co, point.handle_left, point.handle_right)]
        point.co = co
        # Straight edges have automatic handles, which must stay that way.
        if point.handle_left_type != "VECTOR":
            point.handle_left_type, point.handle_left = "FREE", a
        if point.handle_right_type != "VECTOR":
            point.handle_right_type, point.handle_right = "FREE", b
    height, bevel = (0.1, 0.028) if i == 0 else (0.045, 0.014)
    curve.dimensions, curve.fill_mode, curve.resolution_u = "2D", "BOTH", 48
    curve.bevel_depth, curve.offset, curve.bevel_resolution, curve.extrude = bevel, -bevel, 6, height - bevel
    shape.scale, shape.location = (1, 1, 1), (0, 0, top + height)
    top += 2 * height - 0.02

    material = bpy.data.materials.new(f"layer {i}")
    material.use_nodes = True
    surface = material.node_tree.nodes["Principled BSDF"].inputs
    surface["Base Color"].default_value = linear(color)
    surface["Roughness"].default_value = 0.42
    if i == len(shapes) - 1:  # the fire
        surface["Emission Color"].default_value = linear(color)
        surface["Emission Strength"].default_value = 0.55
    curve.materials.clear()
    curve.materials.append(material)

camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
camera.data.type, camera.data.ortho_scale, camera.location = "ORTHO", 2.1, (0, 0, 6)
scene.collection.objects.link(camera)
scene.camera = camera
area_light((-2, 3, 4), 2.2, 150)
area_light((3, -2, 5), 4, 55)
scene.world = bpy.data.worlds.new("world")
scene.world.use_nodes = True
background = scene.world.node_tree.nodes["Background"].inputs
background[0].default_value, background[1].default_value = (1, 1, 1, 1), 0.45

scene.render.engine = "CYCLES"
scene.cycles.samples, scene.cycles.use_denoising = 128, True
scene.render.film_transparent = True
scene.view_settings.view_transform = "Standard"
scene.render.resolution_x = scene.render.resolution_y = 1024
scene.render.filepath = str(HERE / "logo.png")
bpy.ops.render.render(write_still=True)
