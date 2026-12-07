---
name: cad-3d
description: 3D models and parts (brackets, enclosures, mounts, mugs, figures): OpenSCAD, build123d (real fillets, STEP), Blender for organic shapes; STL/STEP/3MF export, previews, slicing for John's Adventurer 5M
---
# 3D models

Pick the tool:
- **OpenSCAD**: most mechanical parts (plates, brackets, boxes, holes, text). Fast, reliable.
- **build123d** (toolbox Python): when you need real fillets/chamfers on edges, STEP files for CAD, or sketches
  extruded along paths.
- **Blender** (bpy, headless): organic or sculpted shapes, format conversion. CPU only; no renders on the GPU.

## Steps
1. Write down the dimensions from the request (mm). Missing ones: pick sensible values and say which you chose.
2. Write the model as parameters at the top, then geometry.
3. Export, then look: `python -m look part.scad` (or `part.stl`) gives an iso and a top view. Read both. Check
   the shape and the features (holes, fillets, wall thickness) match the request.
4. Check numbers, not just looks: for an STL,
   `python -c "import trimesh; m = trimesh.load('part.stl'); print(m.bounds, m.is_watertight, m.volume)"`.
   Printable parts must be watertight; bounds must match the requested size.

## OpenSCAD
```scad
$fn = 64;
L = 60; W = 30; T = 4; R = 3; HOLE = 5; PITCH = 40;
difference() {
  hull() for (x = [R, L - R], y = [R, W - R]) translate([x, y, 0]) cylinder(r = R, h = T);   // rounded plate
  for (x = [L/2 - PITCH/2, L/2 + PITCH/2]) translate([x, W/2, -1]) cylinder(d = HOLE, h = T + 2);
}
```
Export: `"/c/Program Files/OpenSCAD/openscad.exe" -o part.stl part.scad` (also .3mf, .off; .png for a picture).
Text: `linear_extrude(1) text("ABC", size = 6, font = "Arial:style=Bold", halign = "center");`.

## build123d
```python
from build123d import *
with BuildPart() as p:
    Box(60, 30, 4)
    fillet(p.edges().filter_by(Axis.Z), radius=3)
    with Locations((-20, 0), (20, 0)):
        Hole(radius=2.5)
export_stl(p.part, "bracket.stl"); export_step(p.part, "bracket.step")
```
Enclosure tip: make the outer box, `offset(amount=-wall, openings=p.faces().sort_by(Axis.Z)[-1])` to shell it.

## Blender (organic shapes)
`"/c/Program Files/Blender Foundation/Blender 4.5/blender.exe" -b --factory-startup -P make.py`
```python
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()            # clear the default scene
bpy.ops.mesh.primitive_cylinder_add(radius=40, depth=80, location=(0, 0, 40))  # Blender units = mm if exported x1
body = bpy.context.object
# ... modifiers: bpy.ops.object.modifier_add(type="SOLIDIFY"); body.modifiers["Solidify"].thickness = 3
bpy.ops.wm.stl_export(filepath=r"C:\full\path\mug.stl")                       # Blender 4.x exporter
```
Then preview the STL with `python -m look mug.stl`. Don't render in Blender (GPU); a real render only if John
asks, on the CPU through the hub (see PC.md).

## Printing
Slicing and the printer: read the memory note `reference_3d_printing.md` first (OrcaSlicer CLI, John's AD5M
profile, the thumbnail step). Design for FDM: walls at least 1.2 mm, holes 0.2 to 0.3 mm oversize, flat face down,
overhangs under 45 degrees. Never send to the printer without asking John.
