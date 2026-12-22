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


def add_cone(name, r1, r2, depth, loc=(0, 0, 0), rot=(0, 0, 0), verts=18, mat=None):
    bpy.ops.mesh.primitive_cone_add(
        vertices=verts, radius1=r1, radius2=r2, depth=depth, location=loc, rotation=rot
    )
    obj = bpy.context.active_object
    obj.name = name
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


def add_sphere(name, radius, loc=(0, 0, 0), scale=(1, 1, 1), rot=(0, 0, 0), segs=20, rings=14, mat=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segs, ring_count=rings, radius=radius, location=loc, rotation=rot)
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


def parent_keep_transform(child, parent):
    if child is None or parent is None:
        return
    bpy.ops.object.select_all(action="DESELECT")
    child.select_set(True)
    parent.select_set(True)
    bpy.context.view_layer.objects.active = parent
    bpy.ops.object.parent_set(type="OBJECT", keep_transform=True)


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
    m_shirt = make_mat("WorkerShirt", (0.29, 0.50, 0.66), roughness=0.68, coat=0.08)
    m_apron = make_mat("WorkerApron", (0.95, 0.91, 0.84), roughness=0.76)
    m_brass = make_mat("WorkerBadge", (0.85, 0.68, 0.36), roughness=0.28, metallic=0.85)
    m_skin = make_mat("WorkerSkin", (0.96, 0.81, 0.68), roughness=0.72)
    m_hair = make_mat("WorkerHair", (0.22, 0.16, 0.12), roughness=0.82)
    m_pants = make_mat("WorkerPants", (0.22, 0.25, 0.30), roughness=0.78)
    m_shoe = make_mat("WorkerShoe", (0.35, 0.23, 0.16), roughness=0.60)
    m_eye = make_mat("WorkerEye", (0.10, 0.09, 0.09), roughness=0.18)
    m_spark = make_mat("WorkerEyeSpark", (1.0, 1.0, 1.0), roughness=0.12, emission=(1.0, 1.0, 1.0), emission_strength=0.35)
    m_cheek = make_mat("WorkerCheek", (0.94, 0.60, 0.55), roughness=0.76)
    m_hs_band = make_mat("HeadsetBand", (0.16, 0.21, 0.27), roughness=0.36, metallic=0.35)
    m_hs_cup = make_mat("HeadsetCup", (0.85, 0.42, 0.30), roughness=0.38)

    # Articulated Left & Right Legs (pivots at hips Z = 0.21) for walking patrols & hops
    left_leg = join_objects(
        [
            add_cyl("LegLMesh", 0.056, 0.18, loc=(-0.072, 0.0, 0.13), verts=14, mat=m_pants),
            add_sphere("ShoeL", 0.062, loc=(-0.072, -0.032, 0.036), scale=(0.95, 1.32, 0.6), segs=14, rings=10, mat=m_shoe),
        ],
        "LeftLeg",
    )
    set_origin(left_leg, (-0.072, 0.0, 0.21))

    right_leg = join_objects(
        [
            add_cyl("LegRMesh", 0.056, 0.18, loc=(0.072, 0.0, 0.13), verts=14, mat=m_pants),
            add_sphere("ShoeR", 0.062, loc=(0.072, -0.032, 0.036), scale=(0.95, 1.32, 0.6), segs=14, rings=10, mat=m_shoe),
        ],
        "RightLeg",
    )
    set_origin(right_leg, (0.072, 0.0, 0.21))

    # Torso + craftsman apron + pocket + brass pin badge (pivot at waist Z = 0.21)
    t_parts = [
        add_sphere("BodyCore", 0.155, loc=(0.0, 0.0, 0.35), scale=(1.02, 0.88, 1.15), segs=18, rings=14, mat=m_shirt),
        add_box("Apron", (0.20, 0.04, 0.21), loc=(0.0, -0.122, 0.32), mat=m_apron, bevel=0.015),
        add_box("ApronPocket", (0.12, 0.025, 0.085), loc=(0.0, -0.138, 0.285), mat=m_shirt, bevel=0.008),
        add_cyl("BadgePin", 0.018, 0.016, loc=(0.058, -0.138, 0.385), rot=(math.radians(90), 0, 0), verts=12, mat=m_brass),
        add_cyl("Collar", 0.088, 0.05, loc=(0.0, 0.0, 0.49), verts=16, mat=m_apron),
    ]
    torso = join_objects(t_parts, "Torso")
    set_origin(torso, (0.0, 0.0, 0.21))

    # Head with cute sculpted ears, nose & cheeks (pivot at neck Z = 0.51, parented to Torso)
    h_parts = [
        add_sphere("HeadBall", 0.148, loc=(0.0, 0.0, 0.64), scale=(1.04, 1.0, 0.98), segs=22, rings=16, mat=m_skin),
        add_sphere("EarL", 0.032, loc=(-0.148, 0.01, 0.635), scale=(0.55, 0.85, 1.0), segs=10, rings=8, mat=m_skin),
        add_sphere("EarR", 0.032, loc=(0.148, 0.01, 0.635), scale=(0.55, 0.85, 1.0), segs=10, rings=8, mat=m_skin),
        add_sphere("Nose", 0.018, loc=(0.0, -0.146, 0.626), scale=(0.9, 0.8, 0.75), segs=10, rings=8, mat=m_skin),
        add_sphere("CheekL", 0.025, loc=(-0.086, -0.122, 0.612), scale=(1.0, 0.35, 0.65), segs=10, rings=8, mat=m_cheek),
        add_sphere("CheekR", 0.025, loc=(0.086, -0.122, 0.612), scale=(1.0, 0.35, 0.65), segs=10, rings=8, mat=m_cheek),
    ]
    head = join_objects(h_parts, "Head")
    set_origin(head, (0.0, 0.0, 0.51))

    # Separate Eyes node (with catchlight dots) parented to Head so eye-blinks move cleanly with head turns
    eyes = join_objects(
        [
            add_sphere("EyeL", 0.0185, loc=(-0.052, -0.137, 0.648), segs=12, rings=10, mat=m_eye),
            add_sphere("EyeR", 0.0185, loc=(0.052, -0.137, 0.648), segs=12, rings=10, mat=m_eye),
            add_sphere("CatchL", 0.006, loc=(-0.046, -0.151, 0.655), segs=8, rings=6, mat=m_spark),
            add_sphere("CatchR", 0.006, loc=(0.058, -0.151, 0.655), segs=8, rings=6, mat=m_spark),
        ],
        "Eyes",
    )
    set_origin(eyes, (0.0, -0.138, 0.648))

    # Stylized fluffy hair cap parented to Head
    hair = join_objects(
        [
            add_sphere("HairMain", 0.157, loc=(0.0, 0.026, 0.695), scale=(1.05, 1.03, 0.73), segs=18, rings=12, mat=m_hair),
            add_sphere("HairFringe", 0.084, loc=(-0.048, -0.096, 0.735), scale=(1.32, 0.65, 0.56), segs=12, rings=8, mat=m_hair),
            add_sphere("HairTuft", 0.042, loc=(0.03, 0.02, 0.79), scale=(0.65, 0.85, 1.15), segs=10, rings=8, mat=m_hair),
        ],
        "Hair",
    )
    set_origin(hair, (0.0, 0.0, 0.64))

    # Optional headset node parented to Head
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.162, minor_radius=0.014, major_segments=20, minor_segments=8,
        location=(0.0, 0.0, 0.66), rotation=(math.radians(90), 0.0, 0.0),
    )
    band = bpy.context.active_object
    bm = bmesh.new()
    bm.from_mesh(band.data)
    to_del = [v for v in bm.verts if v.co.z < -0.02]
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(band.data)
    bm.free()
    assign_mat(band, m_hs_band)
    smooth_shade(band)

    cup_l = add_cyl("CupL", 0.043, 0.036, loc=(-0.162, 0.0, 0.64), rot=(0, math.radians(90), 0), verts=14, mat=m_hs_cup, bevel=0.006)
    cup_r = add_cyl("CupR", 0.043, 0.036, loc=(0.162, 0.0, 0.64), rot=(0, math.radians(90), 0), verts=14, mat=m_hs_cup, bevel=0.006)
    headset = join_objects([band, cup_l, cup_r], "Headset")
    set_origin(headset, (0.0, 0.0, 0.64))

    # Left & Right arms parented to Torso with shoulder pivots
    left_arm = join_objects(
        [
            add_cyl("SleeveL", 0.046, 0.18, loc=(-0.185, -0.02, 0.35), rot=(0.25, 0.0, 0.12), verts=12, mat=m_shirt),
            add_sphere("HandL", 0.043, loc=(-0.195, -0.05, 0.255), segs=12, rings=10, mat=m_skin),
        ],
        "LeftArm",
    )
    set_origin(left_arm, (-0.18, 0.0, 0.42))

    right_arm = join_objects(
        [
            add_cyl("SleeveR", 0.046, 0.18, loc=(0.185, -0.02, 0.35), rot=(0.25, 0.0, -0.12), verts=12, mat=m_shirt),
            add_sphere("HandR", 0.043, loc=(0.195, -0.05, 0.255), segs=12, rings=10, mat=m_skin),
        ],
        "RightArm",
    )
    set_origin(right_arm, (0.18, 0.0, 0.42))

    parent_keep_transform(eyes, head)
    parent_keep_transform(hair, head)
    parent_keep_transform(headset, head)
    parent_keep_transform(head, torso)
    parent_keep_transform(left_arm, torso)
    parent_keep_transform(right_arm, torso)

    export_glb("worker.glb")


def build_papercut_theatre():
    reset_scene()
    m_walnut = make_mat("WalnutWood", (0.34, 0.21, 0.13), roughness=0.48, coat=0.18)
    m_brass = make_mat("AgedBrass", (0.82, 0.65, 0.33), roughness=0.26, metallic=0.88)
    m_sky = make_mat("TheatreSky", (0.13, 0.25, 0.37), roughness=0.82)
    m_mountain = make_mat("PaperMountain", (0.23, 0.44, 0.56), roughness=0.80)
    m_gold_arch = make_mat("PaperGold", (0.92, 0.73, 0.44), roughness=0.78)
    m_boat = make_mat("PaperBoat", (0.96, 0.89, 0.74), roughness=0.74)
    m_coral = make_mat("PaperCoral", (0.88, 0.45, 0.35), roughness=0.76)
    m_moon = make_mat("PaperMoon", (1.0, 0.94, 0.76), roughness=0.55, emission=(1.0, 0.90, 0.62), emission_strength=0.85)

    frame_parts = [
        add_box("Base", (1.46, 0.66, 0.10), loc=(0, 0, 0.05), mat=m_walnut, bevel=0.018),
        add_box("BaseTrim", (1.49, 0.69, 0.025), loc=(0, 0, 0.10), mat=m_brass, bevel=0.005),
        add_box("PillarL", (0.13, 0.54, 0.92), loc=(-0.64, 0.0, 0.56), mat=m_walnut, bevel=0.014),
        add_box("PillarR", (0.13, 0.54, 0.92), loc=(0.64, 0.0, 0.56), mat=m_walnut, bevel=0.014),
        add_box("Header", (1.46, 0.58, 0.16), loc=(0, 0.0, 1.03), mat=m_walnut, bevel=0.018),
        add_box("BrassFrameTop", (1.30, 0.04, 0.04), loc=(0, -0.27, 0.94), mat=m_brass, bevel=0.006),
        add_box("BrassFrameL", (0.04, 0.04, 0.84), loc=(-0.56, -0.27, 0.52), mat=m_brass, bevel=0.006),
        add_box("BrassFrameR", (0.04, 0.04, 0.84), loc=(0.56, -0.27, 0.52), mat=m_brass, bevel=0.006),
        add_box("SkyBack", (1.20, 0.03, 0.86), loc=(0, 0.24, 0.53), mat=m_sky, bevel=0.004),
    ]
    join_objects(frame_parts, "TheatreFrame")

    # Separate articulated diorama layers for live shadow-theatre parallax!
    moon = join_objects(
        [add_cyl("MoonDisc", 0.108, 0.022, loc=(0.30, 0.20, 0.77), rot=(math.radians(90), 0, 0), verts=22, mat=m_moon)],
        "Moon",
    )
    set_origin(moon, (0.30, 0.20, 0.77))

    mtn_pts = [
        (-0.56, 0.10), (-0.56, 0.45), (-0.41, 0.62), (-0.24, 0.48),
        (-0.04, 0.72), (0.16, 0.52), (0.34, 0.66), (0.56, 0.42), (0.56, 0.10),
    ]
    mtn = join_objects(
        [add_extruded_poly("MtnPoly", mtn_pts, depth=0.024, y_center=0.11, mat=m_mountain)],
        "LayerMountains",
    )
    set_origin(mtn, (0.0, 0.11, 0.10))

    arch_pts = [
        (-0.55, 0.10), (-0.55, 0.34), (-0.40, 0.34), (-0.34, 0.50),
        (-0.24, 0.58), (-0.14, 0.50), (-0.08, 0.34), (0.10, 0.38),
        (0.24, 0.48), (0.38, 0.38), (0.55, 0.28), (0.55, 0.10),
    ]
    bridge = join_objects(
        [add_extruded_poly("BridgePoly", arch_pts, depth=0.024, y_center=-0.02, mat=m_gold_arch)],
        "LayerBridge",
    )
    set_origin(bridge, (0.0, -0.02, 0.10))

    # Tiny sampan boat gliding along the foreground water channel
    boat_pts = [
        (-0.14, 0.15), (-0.10, 0.11), (0.10, 0.11), (0.15, 0.16),
        (0.06, 0.16), (0.04, 0.22), (-0.05, 0.22), (-0.07, 0.16),
    ]
    boat = join_objects(
        [add_extruded_poly("BoatPoly", boat_pts, depth=0.02, y_center=-0.10, mat=m_boat)],
        "LayerBoat",
    )
    set_origin(boat, (0.0, -0.10, 0.14))

    fg_l = [(-0.57, 0.10), (-0.57, 0.56), (-0.44, 0.52), (-0.38, 0.36), (-0.28, 0.28), (-0.22, 0.10)]
    fg_r = [(0.57, 0.10), (0.26, 0.10), (0.32, 0.25), (0.42, 0.32), (0.46, 0.48), (0.57, 0.50)]
    coral_l = join_objects(
        [add_extruded_poly("CoralLPoly", fg_l, depth=0.026, y_center=-0.17, mat=m_coral)],
        "LayerCoralL",
    )
    set_origin(coral_l, (-0.40, -0.17, 0.10))

    coral_r = join_objects(
        [add_extruded_poly("CoralRPoly", fg_r, depth=0.026, y_center=-0.17, mat=m_coral)],
        "LayerCoralR",
    )
    set_origin(coral_r, (0.40, -0.17, 0.10))

    export_glb("papercut_theatre.glb")


def build_gpu_tower():
    reset_scene()
    m_chassis = make_mat("TowerChassis", (0.25, 0.30, 0.38), roughness=0.38, metallic=0.38)
    m_trim = make_mat("TowerTrim", (0.16, 0.20, 0.26), roughness=0.32, metallic=0.58)
    m_copper = make_mat("TowerCopper", (0.80, 0.47, 0.28), roughness=0.28, metallic=0.88)
    m_glass = make_mat("TowerGlass", (0.48, 0.62, 0.78), roughness=0.12, metallic=0.18)
    m_foot = make_mat("TowerFoot", (0.14, 0.16, 0.20), roughness=0.72)

    parts = []
    for fx in (-0.24, 0.24):
        for fy in (-0.32, 0.32):
            parts.append(add_cyl("Foot", 0.05, 0.04, loc=(fx, fy, 0.02), verts=12, mat=m_foot))

    parts.append(add_box("Chassis", (0.64, 0.80, 1.34), loc=(0, 0, 0.71), mat=m_chassis, bevel=0.036, segs=3))
    parts.append(add_box("FrontBezel", (0.58, 0.06, 1.24), loc=(0, -0.39, 0.71), mat=m_trim, bevel=0.016))

    for i in range(4):
        lz = 0.20 + i * 0.055
        parts.append(add_box(f"Louver{i}", (0.46, 0.04, 0.022), loc=(0, -0.415, lz), rot=(0.25, 0, 0), mat=m_copper, bevel=0.004))

    parts.append(add_box("SidePanelFrame", (0.03, 0.56, 0.72), loc=(0.315, 0.0, 0.78), mat=m_trim, bevel=0.008))
    parts.append(add_box("SideGlass", (0.018, 0.50, 0.64), loc=(0.326, 0.0, 0.78), mat=m_glass, bevel=0.003))
    for i in range(5):
        parts.append(add_box(f"Fin{i}", (0.02, 0.42, 0.045), loc=(0.305, 0.0, 0.58 + i * 0.10), mat=m_copper, bevel=0.003))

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
    m_base = make_mat("MicBase", (0.18, 0.21, 0.26), roughness=0.42, metallic=0.68)
    m_brass = make_mat("MicBrass", (0.84, 0.67, 0.34), roughness=0.24, metallic=0.90)
    m_mesh = make_mat("MicMesh", (0.91, 0.77, 0.44), roughness=0.38, metallic=0.84)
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

    parts.append(add_cyl("PopArm", 0.01, 0.18, loc=(0.09, -0.09, 0.74), rot=(0.55, 0.6, 0), verts=10, mat=m_base))
    parts.append(add_cyl("PopRing", 0.095, 0.016, loc=(0.0, -0.15, 0.88), rot=(math.radians(90), 0, 0), verts=22, mat=m_pop, bevel=0.004))

    join_objects(parts, "StudioMic")
    export_glb("studio_mic.glb")


def build_desk_lamp():
    reset_scene()
    m_brass = make_mat("LampBrass", (0.84, 0.66, 0.33), roughness=0.25, metallic=0.88)
    m_shade = make_mat("LampShade", (0.82, 0.44, 0.28), roughness=0.38, metallic=0.28)
    m_bulb = make_mat("LampBulb", (1.0, 0.88, 0.62), roughness=0.20, emission=(1.0, 0.82, 0.48), emission_strength=1.2)

    parts = [
        add_cyl("LampBase", 0.11, 0.032, loc=(0, 0, 0.016), verts=20, mat=m_brass, bevel=0.008),
        add_cyl("StemLower", 0.014, 0.24, loc=(0, 0.02, 0.14), rot=(0.18, 0, 0), verts=12, mat=m_brass),
        add_sphere("Joint", 0.024, loc=(0, 0.04, 0.26), segs=12, rings=8, mat=m_brass),
        add_cyl("StemUpper", 0.013, 0.24, loc=(0, -0.02, 0.36), rot=(-0.48, 0, 0), verts=12, mat=m_brass),
    ]
    shade = add_cone("Shade", 0.115, 0.042, 0.13, loc=(0, -0.09, 0.44), rot=(0.35, 0, 0), verts=20, mat=m_shade)
    parts.append(shade)

    bulb = add_sphere("Bulb", 0.046, loc=(0, -0.095, 0.39), segs=14, rings=10, mat=m_bulb)
    join_objects(parts + [bulb], "DeskLamp")
    export_glb("desk_lamp.glb")


def build_bookshelf():
    reset_scene()
    m_wood = make_mat("ShelfWood", (0.58, 0.41, 0.27), roughness=0.54, coat=0.12)
    m_dark = make_mat("ShelfBack", (0.40, 0.28, 0.18), roughness=0.70)
    book_palette = [
        (0.72, 0.36, 0.29),
        (0.25, 0.43, 0.58),
        (0.31, 0.56, 0.40),
        (0.83, 0.64, 0.31),
        (0.48, 0.39, 0.58),
        (0.88, 0.82, 0.70),
    ]
    b_mats = [make_mat(f"BookMat{i}", c, roughness=0.78) for i, c in enumerate(book_palette)]

    parts = [
        add_box("Back", (1.14, 0.04, 1.36), loc=(0, 0.16, 0.68), mat=m_dark, bevel=0.006),
        add_box("SideL", (0.06, 0.36, 1.38), loc=(-0.56, 0, 0.69), mat=m_wood, bevel=0.01),
        add_box("SideR", (0.06, 0.36, 1.38), loc=(0.56, 0, 0.69), mat=m_wood, bevel=0.01),
        add_box("Top", (1.20, 0.40, 0.07), loc=(0, 0, 1.36), mat=m_wood, bevel=0.012),
    ]
    for sz in (0.04, 0.46, 0.90):
        parts.append(add_box(f"Shelf_{sz:.2f}", (1.12, 0.34, 0.05), loc=(0, 0, sz), mat=m_wood, bevel=0.008))

    for row_idx, base_z in enumerate((0.065, 0.485, 0.925)):
        x = -0.44
        for bi in range(6):
            w = 0.095 if bi % 3 != 1 else 0.125
            h = 0.28 + ((row_idx + bi) % 3) * 0.04
            tilt = 0.18 if (row_idx == 1 and bi == 4) else 0.0
            if row_idx == 2 and bi == 5:
                parts.append(add_cyl("Scroll", 0.042, 0.28, loc=(x + 0.06, -0.02, base_z + 0.042), rot=(0, math.radians(90), 0.12), verts=12, mat=b_mats[5]))
            else:
                parts.append(add_box(f"Book_{row_idx}_{bi}", (w, 0.23, h), loc=(x + w * 0.5, -0.02, base_z + h * 0.5), rot=(0, tilt, 0), mat=b_mats[(row_idx * 2 + bi) % len(b_mats)], bevel=0.008))
            x += w + 0.045

    join_objects(parts, "Bookshelf")
    export_glb("bookshelf.glb")


def _make_spoked_reel(name, cx, cy, cz, m_reel, m_brass):
    parts = [
        add_cyl(f"{name}_Disc", 0.138, 0.042, loc=(cx, cy, cz), rot=(math.radians(90), 0, 0), verts=22, mat=m_reel, bevel=0.005),
        add_cyl(f"{name}_Hub", 0.044, 0.056, loc=(cx, cy, cz), rot=(math.radians(90), 0, 0), verts=14, mat=m_brass, bevel=0.004),
    ]
    for si in range(3):
        ang = si * (math.pi / 3.0)
        parts.append(
            add_box(
                f"{name}_Spoke{si}",
                (0.24, 0.054, 0.022),
                loc=(cx, cy, cz),
                rot=(0, ang, 0),
                mat=m_brass,
                bevel=0.003,
            )
        )
    reel = join_objects(parts, name)
    set_origin(reel, (cx, cy, cz))
    return reel


def build_publish_terminal():
    reset_scene()
    m_body = make_mat("TerminalBody", (0.24, 0.29, 0.37), roughness=0.40, metallic=0.34)
    m_panel = make_mat("TerminalPanel", (0.16, 0.20, 0.26), roughness=0.48, metallic=0.28)
    m_brass = make_mat("TerminalBrass", (0.84, 0.67, 0.34), roughness=0.25, metallic=0.88)
    m_accent = make_mat("ChannelAccent", (0.85, 0.42, 0.30), roughness=0.35, emission=(0.85, 0.42, 0.30), emission_strength=0.45)
    m_beacon = make_mat("BeaconTip", (0.16, 0.80, 0.56), roughness=0.22, emission=(0.16, 0.85, 0.58), emission_strength=1.4)
    m_reel = make_mat("FilmReel", (0.58, 0.65, 0.74), roughness=0.28, metallic=0.76)

    cabinet_parts = [
        add_box("Cabinet", (0.88, 0.86, 0.88), loc=(0, 0, 0.44), mat=m_body, bevel=0.036, segs=3),
        add_box("ConsoleDeck", (0.80, 0.32, 0.14), loc=(0, -0.22, 0.90), rot=(0.35, 0, 0), mat=m_panel, bevel=0.015),
        add_cyl("Knob1", 0.042, 0.045, loc=(-0.22, -0.28, 0.96), rot=(0.35, 0, 0), verts=14, mat=m_brass, bevel=0.005),
        add_cyl("Knob2", 0.042, 0.045, loc=(0.0, -0.28, 0.96), rot=(0.35, 0, 0), verts=14, mat=m_brass, bevel=0.005),
        add_cyl("Knob3", 0.042, 0.045, loc=(0.22, -0.28, 0.96), rot=(0.35, 0, 0), verts=14, mat=m_brass, bevel=0.005),
        add_cyl("Mast", 0.032, 0.54, loc=(0.24, 0.22, 1.17), verts=14, mat=m_brass),
        add_box("AccentCollar", (0.90, 0.88, 0.075), loc=(0, 0, 0.86), mat=m_accent, bevel=0.015),
    ]
    join_objects(cabinet_parts, "TerminalCabinet")

    # Articulated spoked reels so film spinning is visibly crisp
    _make_spoked_reel("ReelL", -0.22, 0.04, 1.04, m_reel, m_brass)
    _make_spoked_reel("ReelR", 0.09, 0.04, 1.04, m_reel, m_brass)

    # Articulated parabolic Dish + BeaconTip that gently sweeps the sky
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

    beacon = add_sphere("BeaconSphere", 0.068, loc=(0.24, 0.12, 1.66), segs=14, rings=10, mat=m_beacon)
    dish_asm = join_objects([dish, beacon], "DishAssembly")
    set_origin(dish_asm, (0.24, 0.22, 1.44))

    export_glb("publish_terminal.glb")


def build_ledger_owl():
    """Miniature Ledger Owl companion mascot (perches on Compliance Gate header beam)."""
    reset_scene()
    m_plumage = make_mat("OwlPlumage", (0.36, 0.31, 0.28), roughness=0.72)
    m_wing = make_mat("OwlWing", (0.28, 0.24, 0.22), roughness=0.70)
    m_belly = make_mat("OwlBelly", (0.93, 0.87, 0.76), roughness=0.78)
    m_scarf = make_mat("OwlScarf", (0.16, 0.56, 0.45), roughness=0.66)
    m_gold = make_mat("OwlEyeGold", (0.98, 0.78, 0.22), roughness=0.22, emission=(0.98, 0.74, 0.18), emission_strength=0.45)
    m_pupil = make_mat("OwlPupil", (0.08, 0.08, 0.10), roughness=0.15)
    m_beak = make_mat("OwlBeak", (0.86, 0.62, 0.26), roughness=0.38, metallic=0.25)

    # Talons resting at Z = 0
    talons = []
    for sx in (-0.055, 0.055):
        talons.append(add_sphere(f"Talon_{sx}", 0.036, loc=(sx, -0.025, 0.024), scale=(0.8, 1.35, 0.55), segs=10, rings=8, mat=m_beak))

    body_parts = talons + [
        add_sphere("BodyMain", 0.145, loc=(0.0, 0.0, 0.165), scale=(1.0, 0.92, 1.15), segs=18, rings=14, mat=m_plumage),
        add_sphere("BellyPatch", 0.118, loc=(0.0, -0.042, 0.155), scale=(0.88, 0.75, 1.04), segs=16, rings=12, mat=m_belly),
        add_box("TailFeathers", (0.11, 0.10, 0.035), loc=(0.0, 0.13, 0.08), rot=(-0.38, 0, 0), mat=m_wing, bevel=0.008),
        add_cyl("CollarRing", 0.112, 0.036, loc=(0.0, -0.005, 0.275), verts=16, mat=m_scarf, bevel=0.006),
    ]
    owl_body = join_objects(body_parts, "OwlBody")
    set_origin(owl_body, (0.0, 0.0, 0.0))

    # Articulated wings pivoted at shoulders
    wing_l = join_objects(
        [add_sphere("WingLMesh", 0.105, loc=(-0.148, 0.01, 0.165), scale=(0.34, 0.78, 1.22), rot=(0.12, 0.0, 0.16), segs=14, rings=10, mat=m_wing)],
        "OwlWingL",
    )
    set_origin(wing_l, (-0.125, 0.01, 0.245))

    wing_r = join_objects(
        [add_sphere("WingRMesh", 0.105, loc=(0.148, 0.01, 0.165), scale=(0.34, 0.78, 1.22), rot=(0.12, 0.0, -0.16), segs=14, rings=10, mat=m_wing)],
        "OwlWingR",
    )
    set_origin(wing_r, (0.125, 0.01, 0.245))

    # Articulated OwlHead with raptor ear tufts & glowing amber eyes
    head_parts = [
        add_sphere("HeadDome", 0.132, loc=(0.0, -0.005, 0.375), scale=(1.08, 0.96, 0.94), segs=18, rings=14, mat=m_plumage),
        add_sphere("FaceDiscL", 0.062, loc=(-0.052, -0.088, 0.378), scale=(1.0, 0.45, 0.95), segs=14, rings=10, mat=m_belly),
        add_sphere("FaceDiscR", 0.062, loc=(0.052, -0.088, 0.378), scale=(1.0, 0.45, 0.95), segs=14, rings=10, mat=m_belly),
        add_cone("TuftL", 0.036, 0.006, 0.095, loc=(-0.098, -0.01, 0.485), rot=(0.12, -0.38, 0), verts=10, mat=m_wing),
        add_cone("TuftR", 0.036, 0.006, 0.095, loc=(0.098, -0.01, 0.485), rot=(0.12, 0.38, 0), verts=10, mat=m_wing),
        add_cone("Beak", 0.026, 0.004, 0.062, loc=(0.0, -0.136, 0.352), rot=(math.radians(102), 0, 0), verts=10, mat=m_beak),
    ]
    owl_head = join_objects(head_parts, "OwlHead")
    set_origin(owl_head, (0.0, 0.0, 0.285))

    owl_eyes = join_objects(
        [
            add_sphere("OwlIrisL", 0.034, loc=(-0.052, -0.112, 0.382), scale=(1.0, 0.55, 1.0), segs=12, rings=10, mat=m_gold),
            add_sphere("OwlIrisR", 0.034, loc=(0.052, -0.112, 0.382), scale=(1.0, 0.55, 1.0), segs=12, rings=10, mat=m_gold),
            add_sphere("OwlPupilL", 0.018, loc=(-0.052, -0.126, 0.382), scale=(1.0, 0.5, 1.0), segs=10, rings=8, mat=m_pupil),
            add_sphere("OwlPupilR", 0.018, loc=(0.052, -0.126, 0.382), scale=(1.0, 0.5, 1.0), segs=10, rings=8, mat=m_pupil),
        ],
        "OwlEyes",
    )
    set_origin(owl_eyes, (0.0, -0.115, 0.382))

    parent_keep_transform(owl_eyes, owl_head)
    parent_keep_transform(owl_head, owl_body)
    parent_keep_transform(wing_l, owl_body)
    parent_keep_transform(wing_r, owl_body)

    export_glb("ledger_owl.glb")


def build_xunxun_rabbit():
    """Miniature Xunxun Rabbit companion mascot (patrols & bounds along workshop corridor)."""
    reset_scene()
    m_fur = make_mat("BunnyFur", (0.97, 0.95, 0.91), roughness=0.74)
    m_ear_in = make_mat("BunnyPink", (0.95, 0.68, 0.68), roughness=0.76)
    m_scarf = make_mat("BunnyScarf", (0.86, 0.44, 0.32), roughness=0.68)
    m_eye = make_mat("BunnyEye", (0.11, 0.09, 0.10), roughness=0.16)

    # Quadrupedal compact body facing -Y
    body = join_objects(
        [
            add_sphere("TorsoOval", 0.118, loc=(0.0, 0.02, 0.135), scale=(0.90, 1.28, 0.88), segs=18, rings=14, mat=m_fur),
            add_sphere("CottonTail", 0.044, loc=(0.0, 0.175, 0.155), segs=12, rings=10, mat=m_fur),
            add_cyl("Neckerchief", 0.078, 0.028, loc=(0.0, -0.085, 0.175), rot=(0.45, 0, 0), verts=14, mat=m_scarf, bevel=0.005),
        ],
        "RabbitBody",
    )
    set_origin(body, (0.0, 0.02, 0.12))

    fore_legs = join_objects(
        [
            add_cyl("ForeL", 0.028, 0.10, loc=(-0.052, -0.078, 0.052), verts=10, mat=m_fur),
            add_cyl("ForeR", 0.028, 0.10, loc=(0.052, -0.078, 0.052), verts=10, mat=m_fur),
            add_sphere("PawFL", 0.030, loc=(-0.052, -0.088, 0.018), scale=(0.9, 1.2, 0.55), segs=10, rings=8, mat=m_fur),
            add_sphere("PawFR", 0.030, loc=(0.052, -0.088, 0.018), scale=(0.9, 1.2, 0.55), segs=10, rings=8, mat=m_fur),
        ],
        "ForeLegs",
    )
    set_origin(fore_legs, (0.0, -0.078, 0.10))

    hind_legs = join_objects(
        [
            add_sphere("HaunchL", 0.052, loc=(-0.064, 0.085, 0.078), scale=(0.75, 1.1, 0.95), segs=12, rings=10, mat=m_fur),
            add_sphere("HaunchR", 0.052, loc=(0.064, 0.085, 0.078), scale=(0.75, 1.1, 0.95), segs=12, rings=10, mat=m_fur),
            add_sphere("PawHL", 0.036, loc=(-0.064, 0.065, 0.020), scale=(0.85, 1.45, 0.5), segs=10, rings=8, mat=m_fur),
            add_sphere("PawHR", 0.036, loc=(0.064, 0.065, 0.020), scale=(0.85, 1.45, 0.5), segs=10, rings=8, mat=m_fur),
        ],
        "HindLegs",
    )
    set_origin(hind_legs, (0.0, 0.085, 0.10))

    head = join_objects(
        [
            add_sphere("BunnySkull", 0.096, loc=(0.0, -0.115, 0.235), scale=(1.02, 1.06, 0.95), segs=18, rings=14, mat=m_fur),
            add_sphere("BunnyCheekL", 0.036, loc=(-0.065, -0.155, 0.212), scale=(0.9, 0.8, 0.75), segs=10, rings=8, mat=m_fur),
            add_sphere("BunnyCheekR", 0.036, loc=(0.065, -0.155, 0.212), scale=(0.9, 0.8, 0.75), segs=10, rings=8, mat=m_fur),
            add_sphere("BunnyNose", 0.016, loc=(0.0, -0.212, 0.228), scale=(1.0, 0.7, 0.75), segs=10, rings=8, mat=m_ear_in),
            add_sphere("BunnyEyeL", 0.017, loc=(-0.056, -0.185, 0.252), segs=10, rings=8, mat=m_eye),
            add_sphere("BunnyEyeR", 0.017, loc=(0.056, -0.185, 0.252), segs=10, rings=8, mat=m_eye),
        ],
        "RabbitHead",
    )
    set_origin(head, (0.0, -0.095, 0.19))

    # Independent radar ears (can swivel or fold back into aerodynamic turbo ears!)
    ear_l = join_objects(
        [
            add_sphere("EarLOuter", 0.036, loc=(-0.044, -0.095, 0.385), scale=(0.68, 0.42, 2.35), rot=(-0.12, -0.14, 0), segs=14, rings=10, mat=m_fur),
            add_sphere("EarLInner", 0.022, loc=(-0.044, -0.104, 0.382), scale=(0.62, 0.28, 1.95), rot=(-0.12, -0.14, 0), segs=10, rings=8, mat=m_ear_in),
        ],
        "EarL",
    )
    set_origin(ear_l, (-0.042, -0.095, 0.305))

    ear_r = join_objects(
        [
            add_sphere("EarROuter", 0.036, loc=(0.044, -0.095, 0.385), scale=(0.68, 0.42, 2.35), rot=(-0.12, 0.14, 0), segs=14, rings=10, mat=m_fur),
            add_sphere("EarRInner", 0.022, loc=(0.044, -0.104, 0.382), scale=(0.62, 0.28, 1.95), rot=(-0.12, 0.14, 0), segs=10, rings=8, mat=m_ear_in),
        ],
        "EarR",
    )
    set_origin(ear_r, (0.042, -0.095, 0.305))

    parent_keep_transform(ear_l, head)
    parent_keep_transform(ear_r, head)
    parent_keep_transform(head, body)
    parent_keep_transform(fore_legs, body)
    parent_keep_transform(hind_legs, body)

    export_glb("xunxun_rabbit.glb")


if __name__ == "__main__":
    build_worker()
    build_papercut_theatre()
    build_gpu_tower()
    build_studio_mic()
    build_desk_lamp()
    build_bookshelf()
    build_publish_terminal()
    build_ledger_owl()
    build_xunxun_rabbit()
    print("ALL_9_GLB_READY")
