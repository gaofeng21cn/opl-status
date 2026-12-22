"""
Blender 5.3 headless generator for AutoCast 3D miniature diorama `.glb` assets.

Coordinate convention:
- Build each asset resting on Blender Z = 0, facing -Y (front), +Z up.
- Export with `export_yup=True` so in Three.js it rests on Y = 0, faces +Z, +Y up.
- Always look up Principled BSDF by `node.type == 'BSDF_PRINCIPLED'` and set inputs
  via `input.identifier` (Blender 5.3 locale-safe).
"""
import math
import os
import bpy
import bmesh
from mathutils import Vector, Euler

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def get_bsdf(mat):
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    return bsdf


def make_mat(name, color, roughness=0.65, metallic=0.0, emission=None, emission_strength=0.0, coat=0.0):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name)
    bsdf = get_bsdf(mat)
    rgba = (color[0], color[1], color[2], color[3] if len(color) > 3 else 1.0)
    for inp in bsdf.inputs:
        if inp.identifier == "Base Color":
            inp.default_value = rgba
        elif inp.identifier == "Roughness":
            inp.default_value = roughness
        elif inp.identifier == "Metallic":
            inp.default_value = metallic
        elif inp.identifier == "Coat Weight":
            inp.default_value = coat
        elif inp.identifier == "Emission Color" and emission is not None:
            inp.default_value = (emission[0], emission[1], emission[2], 1.0)
        elif inp.identifier == "Emission Strength" and emission is not None:
            inp.default_value = emission_strength
    return mat


def assign_mat(obj, mat):
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def smooth_shade(obj):
    if obj.type != "MESH":
        return
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_bevel(obj, width=0.015, segments=2):
    mod = obj.modifiers.new(name="Bevel", type="BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(32)


def add_box(name, size, loc=(0, 0, 0), rot=(0, 0, 0), mat=None, bevel=0.012, segs=2, smooth=False):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        add_bevel(obj, width=bevel, segments=segs)
    if mat:
        assign_mat(obj, mat)
    if smooth:
        smooth_shade(obj)
    return obj


def add_cyl(name, radius, depth, loc=(0, 0, 0), rot=(0, 0, 0), verts=20, mat=None, bevel=0.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    if bevel > 0:
        add_bevel(obj, width=bevel, segments=2)
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


def add_sphere(name, radius, loc=(0, 0, 0), scale=(1, 1, 1), segs=20, rings=14, mat=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segs, ring_count=rings, radius=radius, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


def join_objects(objs, name):
    objs = [o for o in objs if o is not None]
    if not objs:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        bpy.context.view_layer.objects.active = o
        for m in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=m.name)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    res = bpy.context.active_object
    res.name = name
    return res


def set_origin(obj, world_pt):
    saved = bpy.context.scene.cursor.location.copy()
    bpy.context.scene.cursor.location = Vector(world_pt)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    bpy.context.scene.cursor.location = saved


def add_extruded_poly(name, pts_2d, depth, y_center=0.0, mat=None, bevel=0.004):
    """Build a crisp flat papercut silhouette in the X-Z plane, extruded along Y."""
    bm = bmesh.new()
    verts = [bm.verts.new((x, y_center - depth * 0.5, z)) for (x, z) in pts_2d]
    face = bm.faces.new(verts)
    ext = bmesh.ops.extrude_face_region(bm, geom=[face])
    ext_verts = [g for g in ext["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=ext_verts, vec=(0, depth, 0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if bevel > 0:
        add_bevel(obj, width=bevel, segments=1)
    if mat:
        assign_mat(obj, mat)
    return obj


def export_glb(filename):
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_normals=True,
        export_materials="EXPORT",
        export_draco_mesh_compression_enable=False,
    )
    size_kb = os.path.getsize(path) / 1024
    print(f"EXPORTED {filename}: {size_kb:.1f} KB")


def build_worker():
    reset_scene()
    m_shirt = make_mat("WorkerShirt", (0.29, 0.50, 0.66), roughness=0.72)
    m_apron = make_mat("WorkerApron", (0.94, 0.90, 0.82), roughness=0.80)
    m_skin = make_mat("WorkerSkin", (0.96, 0.81, 0.68), roughness=0.74)
    m_hair = make_mat("WorkerHair", (0.22, 0.16, 0.12), roughness=0.84)
    m_pants = make_mat("WorkerPants", (0.22, 0.25, 0.30), roughness=0.80)
    m_shoe = make_mat("WorkerShoe", (0.35, 0.23, 0.16), roughness=0.65)
    m_eye = make_mat("WorkerEye", (0.12, 0.10, 0.09), roughness=0.25)
    m_cheek = make_mat("WorkerCheek", (0.94, 0.62, 0.56), roughness=0.78)
    m_hs_band = make_mat("HeadsetBand", (0.16, 0.21, 0.27), roughness=0.38, metallic=0.3)
    m_hs_cup = make_mat("HeadsetCup", (0.85, 0.42, 0.30), roughness=0.40)

    # Legs & shoes resting on Z = 0
    l_parts = [
        add_cyl("LegL", 0.056, 0.18, loc=(-0.072, 0.0, 0.13), verts=14, mat=m_pants),
        add_cyl("LegR", 0.056, 0.18, loc=(0.072, 0.0, 0.13), verts=14, mat=m_pants),
        add_sphere("ShoeL", 0.062, loc=(-0.072, -0.032, 0.036), scale=(0.95, 1.32, 0.6), segs=14, rings=10, mat=m_shoe),
        add_sphere("ShoeR", 0.062, loc=(0.072, -0.032, 0.036), scale=(0.95, 1.32, 0.6), segs=14, rings=10, mat=m_shoe),
    ]
    join_objects(l_parts, "Legs")

    # Torso + apron + collar (pivot at waist Z = 0.21)
    t_parts = [
        add_sphere("BodyCore", 0.155, loc=(0.0, 0.0, 0.35), scale=(1.02, 0.88, 1.15), segs=18, rings=14, mat=m_shirt),
        add_box("Apron", (0.20, 0.04, 0.21), loc=(0.0, -0.12, 0.32), mat=m_apron, bevel=0.015),
        add_cyl("Collar", 0.088, 0.05, loc=(0.0, 0.0, 0.49), verts=16, mat=m_apron),
    ]
    torso = join_objects(t_parts, "Torso")
    set_origin(torso, (0.0, 0.0, 0.21))

    # Head with cute sculpted ears, eyes & subtle cheeks (pivot at neck)
    h_parts = [
        add_sphere("HeadBall", 0.148, loc=(0.0, 0.0, 0.64), scale=(1.04, 1.0, 0.98), segs=22, rings=16, mat=m_skin),
        add_sphere("EarL", 0.032, loc=(-0.148, 0.01, 0.635), scale=(0.55, 0.85, 1.0), segs=10, rings=8, mat=m_skin),
        add_sphere("EarR", 0.032, loc=(0.148, 0.01, 0.635), scale=(0.55, 0.85, 1.0), segs=10, rings=8, mat=m_skin),
        add_sphere("EyeL", 0.017, loc=(-0.052, -0.138, 0.648), segs=10, rings=8, mat=m_eye),
        add_sphere("EyeR", 0.017, loc=(0.052, -0.138, 0.648), segs=10, rings=8, mat=m_eye),
        add_sphere("CheekL", 0.024, loc=(-0.086, -0.122, 0.612), scale=(1.0, 0.35, 0.65), segs=10, rings=8, mat=m_cheek),
        add_sphere("CheekR", 0.024, loc=(0.086, -0.122, 0.612), scale=(1.0, 0.35, 0.65), segs=10, rings=8, mat=m_cheek),
    ]
    head = join_objects(h_parts, "Head")
    set_origin(head, (0.0, 0.0, 0.51))

    # Stylized fluffy hair cap + subtle beret contour
    hair_parts = [
        add_sphere("HairMain", 0.156, loc=(0.0, 0.028, 0.695), scale=(1.04, 1.02, 0.72), segs=18, rings=12, mat=m_hair),
        add_sphere("HairFringe", 0.082, loc=(-0.05, -0.095, 0.735), scale=(1.3, 0.65, 0.55), segs=12, rings=8, mat=m_hair),
    ]
    join_objects(hair_parts, "Hair")

    # Left & Right arms with pivot at shoulders (-/+0.18, 0, 0.42)
    la_parts = [
        add_cyl("SleeveL", 0.046, 0.18, loc=(-0.185, -0.02, 0.35), rot=(0.25, 0.0, 0.12), verts=12, mat=m_shirt),
        add_sphere("HandL", 0.043, loc=(-0.195, -0.05, 0.255), segs=12, rings=10, mat=m_skin),
    ]
    left_arm = join_objects(la_parts, "LeftArm")
    set_origin(left_arm, (-0.18, 0.0, 0.42))

    ra_parts = [
        add_cyl("SleeveR", 0.046, 0.18, loc=(0.185, -0.02, 0.35), rot=(0.25, 0.0, -0.12), verts=12, mat=m_shirt),
        add_sphere("HandR", 0.043, loc=(0.195, -0.05, 0.255), segs=12, rings=10, mat=m_skin),
    ]
    right_arm = join_objects(ra_parts, "RightArm")
    set_origin(right_arm, (0.18, 0.0, 0.42))

    # Optional headset node
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.16, minor_radius=0.014, major_segments=20, minor_segments=8,
        location=(0.0, 0.0, 0.66), rotation=(math.radians(90), 0.0, 0.0),
    )
    band = bpy.context.active_object
    # Trim bottom half of torus
    bm = bmesh.new()
    bm.from_mesh(band.data)
    to_del = [v for v in bm.verts if v.co.z < -0.02]
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(band.data)
    bm.free()
    assign_mat(band, m_hs_band)
    smooth_shade(band)

    cup_l = add_cyl("CupL", 0.042, 0.036, loc=(-0.16, 0.0, 0.64), rot=(0, math.radians(90), 0), verts=14, mat=m_hs_cup, bevel=0.006)
    cup_r = add_cyl("CupR", 0.042, 0.036, loc=(0.16, 0.0, 0.64), rot=(0, math.radians(90), 0), verts=14, mat=m_hs_cup, bevel=0.006)
    join_objects([band, cup_l, cup_r], "Headset")

    export_glb("worker.glb")


def build_papercut_theatre():
    reset_scene()
    m_walnut = make_mat("WalnutWood", (0.34, 0.21, 0.13), roughness=0.52)
    m_brass = make_mat("AgedBrass", (0.80, 0.63, 0.32), roughness=0.30, metallic=0.84)
    m_sky = make_mat("TheatreSky", (0.14, 0.26, 0.37), roughness=0.84)
    m_mountain = make_mat("PaperMountain", (0.23, 0.43, 0.54), roughness=0.82)
    m_gold_arch = make_mat("PaperGold", (0.91, 0.72, 0.45), roughness=0.80)
    m_coral = make_mat("PaperCoral", (0.87, 0.45, 0.35), roughness=0.78)
    m_moon = make_mat("PaperMoon", (1.0, 0.94, 0.76), roughness=0.65, emission=(1.0, 0.90, 0.64), emission_strength=0.6)

    parts = []
    # Base plinth + stepped apron
    parts.append(add_box("Base", (1.46, 0.66, 0.10), loc=(0, 0, 0.05), mat=m_walnut, bevel=0.018))
    parts.append(add_box("BaseTrim", (1.49, 0.69, 0.025), loc=(0, 0, 0.10), mat=m_brass, bevel=0.005))

    # Theatre proscenium outer arch (pillars + header)
    parts.append(add_box("PillarL", (0.13, 0.54, 0.92), loc=(-0.64, 0.0, 0.56), mat=m_walnut, bevel=0.014))
    parts.append(add_box("PillarR", (0.13, 0.54, 0.92), loc=(0.64, 0.0, 0.56), mat=m_walnut, bevel=0.014))
    parts.append(add_box("Header", (1.46, 0.58, 0.16), loc=(0, 0.0, 1.03), mat=m_walnut, bevel=0.018))
    parts.append(add_box("BrassFrameTop", (1.30, 0.04, 0.04), loc=(0, -0.27, 0.94), mat=m_brass, bevel=0.006))
    parts.append(add_box("BrassFrameL", (0.04, 0.04, 0.84), loc=(-0.56, -0.27, 0.52), mat=m_brass, bevel=0.006))
    parts.append(add_box("BrassFrameR", (0.04, 0.04, 0.84), loc=(0.56, -0.27, 0.52), mat=m_brass, bevel=0.006))

    # Back sky panel
    parts.append(add_box("SkyBack", (1.20, 0.03, 0.86), loc=(0, 0.24, 0.53), mat=m_sky, bevel=0.004))

    # Glowing moon in top-right back layer
    parts.append(add_cyl("Moon", 0.105, 0.02, loc=(0.30, 0.21, 0.77), rot=(math.radians(90), 0, 0), verts=20, mat=m_moon))

    # Layer 1: rolling mountains silhouette
    mtn_pts = [
        (-0.58, 0.10), (-0.58, 0.45), (-0.42, 0.62), (-0.24, 0.48),
        (-0.04, 0.72), (0.16, 0.52), (0.34, 0.66), (0.58, 0.42), (0.58, 0.10),
    ]
    parts.append(add_extruded_poly("LayerMountains", mtn_pts, depth=0.026, y_center=0.10, mat=m_mountain))

    # Layer 2: warm gold pagoda / arched bridge silhouette
    arch_pts = [
        (-0.58, 0.10), (-0.58, 0.34), (-0.40, 0.34), (-0.34, 0.50),
        (-0.24, 0.58), (-0.14, 0.50), (-0.08, 0.34), (0.10, 0.38),
        (0.24, 0.48), (0.38, 0.38), (0.58, 0.28), (0.58, 0.10),
    ]
    parts.append(add_extruded_poly("LayerBridge", arch_pts, depth=0.026, y_center=-0.04, mat=m_gold_arch))

    # Layer 3: foreground coral cloud / pine silhouettes on left & right
    fg_l = [(-0.58, 0.10), (-0.58, 0.56), (-0.44, 0.52), (-0.38, 0.36), (-0.28, 0.28), (-0.22, 0.10)]
    fg_r = [(0.58, 0.10), (0.26, 0.10), (0.32, 0.25), (0.42, 0.32), (0.46, 0.48), (0.58, 0.50)]
    parts.append(add_extruded_poly("LayerCoralL", fg_l, depth=0.026, y_center=-0.16, mat=m_coral))
    parts.append(add_extruded_poly("LayerCoralR", fg_r, depth=0.026, y_center=-0.16, mat=m_coral))

    join_objects(parts, "PapercutTheatre")
    export_glb("papercut_theatre.glb")


def build_gpu_tower():
    reset_scene()
    m_chassis = make_mat("TowerChassis", (0.25, 0.30, 0.38), roughness=0.40, metallic=0.35)
    m_trim = make_mat("TowerTrim", (0.16, 0.20, 0.26), roughness=0.35, metallic=0.55)
    m_copper = make_mat("TowerCopper", (0.78, 0.46, 0.28), roughness=0.32, metallic=0.86)
    m_glass = make_mat("TowerGlass", (0.48, 0.62, 0.78), roughness=0.14, metallic=0.15)
    m_foot = make_mat("TowerFoot", (0.14, 0.16, 0.20), roughness=0.72)

    parts = []
    # Rubber feet
    for fx in (-0.24, 0.24):
        for fy in (-0.32, 0.32):
            parts.append(add_cyl("Foot", 0.05, 0.04, loc=(fx, fy, 0.02), verts=12, mat=m_foot))

    # Main beveled industrial tower body (top rests around Z = 1.40)
    parts.append(add_box("Chassis", (0.64, 0.80, 1.34), loc=(0, 0, 0.71), mat=m_chassis, bevel=0.036, segs=3))

    # Front bezel frame
    parts.append(add_box("FrontBezel", (0.58, 0.06, 1.24), loc=(0, -0.39, 0.71), mat=m_trim, bevel=0.016))

    # Lower louver fins (leave upper space cleanly open for Three.js live LED bars)
    for i in range(4):
        lz = 0.20 + i * 0.055
        parts.append(add_box(f"Louver{i}", (0.46, 0.04, 0.022), loc=(0, -0.415, lz), rot=(0.25, 0, 0), mat=m_copper, bevel=0.004))

    # Side inspection recess + copper heatsink ribs
    parts.append(add_box("SidePanelFrame", (0.03, 0.56, 0.72), loc=(0.315, 0.0, 0.78), mat=m_trim, bevel=0.008))
    parts.append(add_box("SideGlass", (0.018, 0.50, 0.64), loc=(0.326, 0.0, 0.78), mat=m_glass, bevel=0.003))
    for i in range(5):
        parts.append(add_box(f"Fin{i}", (0.02, 0.42, 0.045), loc=(0.305, 0.0, 0.58 + i * 0.10), mat=m_copper, bevel=0.003))

    # Top fan shroud ring (sits flush around Z = 1.39 - 1.44 so Three.js spinning blades sit cleanly inside)
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.22, minor_radius=0.032, major_segments=24, minor_segments=10,
        location=(0, 0, 1.40),
    )
    shroud = bpy.context.active_object
    shroud.name = "FanShroud"
    assign_mat(shroud, m_trim)
    smooth_shade(shroud)
    parts.append(shroud)

    join_objects(parts, "GpuTower")
    export_glb("gpu_tower.glb")


def build_studio_mic():
    reset_scene()
    m_base = make_mat("MicBase", (0.18, 0.21, 0.26), roughness=0.45, metallic=0.65)
    m_brass = make_mat("MicBrass", (0.82, 0.66, 0.34), roughness=0.26, metallic=0.88)
    m_mesh = make_mat("MicMesh", (0.90, 0.76, 0.44), roughness=0.42, metallic=0.80)
    m_pop = make_mat("PopFilter", (0.16, 0.18, 0.22), roughness=0.85)

    parts = [
        add_cyl("StandBase", 0.20, 0.05, loc=(0, 0, 0.025), verts=24, mat=m_base, bevel=0.01),
        add_cyl("StandCol", 0.026, 0.62, loc=(0, 0, 0.36), verts=16, mat=m_base),
        add_cyl("Clutch", 0.042, 0.06, loc=(0, 0, 0.44), verts=16, mat=m_brass, bevel=0.006),
        add_cyl("MicBody", 0.064, 0.18, loc=(0, 0, 0.74), verts=20, mat=m_base, bevel=0.008),
        add_cyl("MicGrille", 0.068, 0.14, loc=(0, 0, 0.89), verts=20, mat=m_mesh, bevel=0.01),
        add_sphere("MicCap", 0.068, loc=(0, 0, 0.96), scale=(1, 1, 0.52), segs=18, rings=10, mat=m_brass),
    ]
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.105, minor_radius=0.012, major_segments=22, minor_segments=8,
        location=(0, 0, 0.76),
    )
    shock = bpy.context.active_object
    assign_mat(shock, m_brass)
    smooth_shade(shock)
    parts.append(shock)

    # Pop filter arm & disc facing -Y
    parts.append(add_cyl("PopArm", 0.01, 0.18, loc=(0.09, -0.09, 0.74), rot=(0.55, 0.6, 0), verts=10, mat=m_base))
    parts.append(add_cyl("PopRing", 0.095, 0.016, loc=(0.0, -0.15, 0.88), rot=(math.radians(90), 0, 0), verts=22, mat=m_pop, bevel=0.004))

    join_objects(parts, "StudioMic")
    export_glb("studio_mic.glb")


def build_desk_lamp():
    reset_scene()
    m_brass = make_mat("LampBrass", (0.82, 0.64, 0.32), roughness=0.28, metallic=0.86)
    m_shade = make_mat("LampShade", (0.82, 0.44, 0.28), roughness=0.42, metallic=0.25)
    m_bulb = make_mat("LampBulb", (1.0, 0.88, 0.62), roughness=0.22, emission=(1.0, 0.82, 0.48), emission_strength=1.2)

    parts = [
        add_cyl("LampBase", 0.11, 0.032, loc=(0, 0, 0.016), verts=20, mat=m_brass, bevel=0.008),
        add_cyl("StemLower", 0.014, 0.24, loc=(0, 0.02, 0.14), rot=(0.18, 0, 0), verts=12, mat=m_brass),
        add_sphere("Joint", 0.024, loc=(0, 0.04, 0.26), segs=12, rings=8, mat=m_brass),
        add_cyl("StemUpper", 0.013, 0.24, loc=(0, -0.02, 0.36), rot=(-0.48, 0, 0), verts=12, mat=m_brass),
    ]
    bpy.ops.mesh.primitive_cone_add(vertices=20, radius1=0.115, radius2=0.042, depth=0.13, location=(0, -0.09, 0.44), rotation=(0.35, 0, 0))
    shade = bpy.context.active_object
    shade.name = "Shade"
    assign_mat(shade, m_shade)
    smooth_shade(shade)
    parts.append(shade)

    bulb = add_sphere("Bulb", 0.046, loc=(0, -0.095, 0.39), segs=14, rings=10, mat=m_bulb)
    # Keep LampBulb material separable cleanly after join (multi-material object)
    join_objects(parts + [bulb], "DeskLamp")
    export_glb("desk_lamp.glb")


def build_bookshelf():
    reset_scene()
    m_wood = make_mat("ShelfWood", (0.58, 0.41, 0.27), roughness=0.58)
    m_dark = make_mat("ShelfBack", (0.40, 0.28, 0.18), roughness=0.72)
    book_palette = [
        (0.72, 0.36, 0.29),
        (0.25, 0.43, 0.58),
        (0.31, 0.56, 0.40),
        (0.83, 0.64, 0.31),
        (0.48, 0.39, 0.58),
        (0.88, 0.82, 0.70),
    ]
    b_mats = [make_mat(f"BookMat{i}", c, roughness=0.80) for i, c in enumerate(book_palette)]

    parts = [
        add_box("Back", (1.14, 0.04, 1.36), loc=(0, 0.16, 0.68), mat=m_dark, bevel=0.006),
        add_box("SideL", (0.06, 0.36, 1.38), loc=(-0.56, 0, 0.69), mat=m_wood, bevel=0.01),
        add_box("SideR", (0.06, 0.36, 1.38), loc=(0.56, 0, 0.69), mat=m_wood, bevel=0.01),
        add_box("Top", (1.20, 0.40, 0.07), loc=(0, 0, 1.36), mat=m_wood, bevel=0.012),
    ]
    for sz in (0.04, 0.46, 0.90):
        parts.append(add_box(f"Shelf_{sz:.2f}", (1.12, 0.34, 0.05), loc=(0, 0, sz), mat=m_wood, bevel=0.008))

    # Populate 3 shelves with varied hardcover books & rolled blueprint tubes
    for row_idx, base_z in enumerate((0.065, 0.485, 0.925)):
        x = -0.44
        for bi in range(6):
            w = 0.095 if bi % 3 != 1 else 0.125
            h = 0.28 + ((row_idx + bi) % 3) * 0.04
            tilt = 0.18 if (row_idx == 1 and bi == 4) else 0.0
            if row_idx == 2 and bi == 5:
                # Blueprint scroll tube
                parts.append(add_cyl("Scroll", 0.042, 0.28, loc=(x + 0.06, -0.02, base_z + 0.042), rot=(0, math.radians(90), 0.12), verts=12, mat=b_mats[5]))
            else:
                parts.append(add_box(f"Book_{row_idx}_{bi}", (w, 0.23, h), loc=(x + w * 0.5, -0.02, base_z + h * 0.5), rot=(0, tilt, 0), mat=b_mats[(row_idx * 2 + bi) % len(b_mats)], bevel=0.008))
            x += w + 0.045

    join_objects(parts, "Bookshelf")
    export_glb("bookshelf.glb")


def build_publish_terminal():
    reset_scene()
    m_body = make_mat("TerminalBody", (0.24, 0.29, 0.37), roughness=0.44, metallic=0.30)
    m_panel = make_mat("TerminalPanel", (0.16, 0.20, 0.26), roughness=0.50, metallic=0.25)
    m_brass = make_mat("TerminalBrass", (0.82, 0.65, 0.34), roughness=0.28, metallic=0.86)
    m_accent = make_mat("ChannelAccent", (0.85, 0.42, 0.30), roughness=0.35, emission=(0.85, 0.42, 0.30), emission_strength=0.45)
    m_beacon = make_mat("BeaconTip", (0.16, 0.80, 0.56), roughness=0.25, emission=(0.16, 0.85, 0.58), emission_strength=1.4)
    m_reel = make_mat("FilmReel", (0.58, 0.65, 0.74), roughness=0.32, metallic=0.72)

    parts = [
        # Main rounded console cabinet
        add_box("Cabinet", (0.88, 0.86, 0.88), loc=(0, 0, 0.44), mat=m_body, bevel=0.036, segs=3),
        # Slanted control fascia facing -Y
        add_box("ConsoleDeck", (0.80, 0.32, 0.14), loc=(0, -0.22, 0.90), rot=(0.35, 0, 0), mat=m_panel, bevel=0.015),
        # Physical rotary knobs
        add_cyl("Knob1", 0.042, 0.045, loc=(-0.22, -0.28, 0.96), rot=(0.35, 0, 0), verts=14, mat=m_brass, bevel=0.005),
        add_cyl("Knob2", 0.042, 0.045, loc=(0.0, -0.28, 0.96), rot=(0.35, 0, 0), verts=14, mat=m_brass, bevel=0.005),
        add_cyl("Knob3", 0.042, 0.045, loc=(0.22, -0.28, 0.96), rot=(0.35, 0, 0), verts=14, mat=m_brass, bevel=0.005),
        # Dual film reels mounted on top-left
        add_cyl("ReelL", 0.135, 0.055, loc=(-0.22, 0.04, 1.04), rot=(math.radians(90), 0, 0), verts=20, mat=m_reel, bevel=0.006),
        add_cyl("ReelR", 0.135, 0.055, loc=(0.09, 0.04, 1.04), rot=(math.radians(90), 0, 0), verts=20, mat=m_reel, bevel=0.006),
        # Dish antenna mast + parabolic bowl + beacon
        add_cyl("Mast", 0.032, 0.56, loc=(0.24, 0.22, 1.18), verts=14, mat=m_brass),
    ]

    # Account color-coded collar ring
    accent_bar = add_box("AccentCollar", (0.90, 0.88, 0.075), loc=(0, 0, 0.86), mat=m_accent, bevel=0.015)

    # Dish bowl tilted upward toward +Y / sky
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=0.22, location=(0.24, 0.20, 1.50))
    dish = bpy.context.active_object
    bm = bmesh.new()
    bm.from_mesh(dish.data)
    to_del = [v for v in bm.verts if v.co.z > 0.02]
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(dish.data)
    bm.free()
    dish.rotation_euler = Euler((-0.55, 0.25, 0), "XYZ")
    assign_mat(dish, m_reel)
    smooth_shade(dish)
    parts.append(dish)

    beacon = add_sphere("BeaconTip", 0.068, loc=(0.24, 0.12, 1.66), segs=14, rings=10, mat=m_beacon)

    join_objects(parts + [accent_bar, beacon], "PublishTerminal")
    export_glb("publish_terminal.glb")


if __name__ == "__main__":
    build_worker()
    build_papercut_theatre()
    build_gpu_tower()
    build_studio_mic()
    build_desk_lamp()
    build_bookshelf()
    build_publish_terminal()
    print("ALL_7_GLB_READY")
