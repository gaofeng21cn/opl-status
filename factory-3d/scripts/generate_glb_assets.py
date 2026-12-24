"""
Blender 5.3 headless generator & CC0 1.0 open-source asset harmonizer for AutoCast 3D Diorama (`factory-3d`).

Art Direction — Cohesive Nordic-Ash, Satin Alabaster & Brushed Titanium Craft-Broadcast Studio:
- Eliminates warm-walnut / yellow-brass vs. cold-blue steel color clashes across the 8-stage workshop.
- Unifies all architectural furniture, studio booths, racks, and gantries into a single cohesive
  Craft-Broadcast Atelier material language:
    * Satin Alabaster Porcelain `(0.945, 0.955, 0.970)`
    * Pale Nordic White-Ash     `(0.82, 0.79, 0.74)` (warm-neutral low-saturation ash wood)
    * Cool Dove-Slate           `(0.49, 0.55, 0.63)`
    * Anodized Graphite-Slate   `(0.19, 0.23, 0.29)`
    * Brushed Satin Titanium    `(0.77, 0.80, 0.85)` (`metallic=0.82, roughness=0.23`)
    * Studio Sage & Eucalyptus  `(0.25, 0.48, 0.39)`
- Directly integrates public-domain CC0 1.0 3D models from KayKit (Kay Lousberg) and Kenney
  (`factory-3d/assets-src/cc0/`, documented in `factory-3d/THIRD_PARTY_NOTICES.md`) for desks,
  ergonomic chairs, craftsman stools, dual widescreen monitors, ultrawide mastering display,
  decorated multi-tier bookshelves, table lamps, planters, storage canisters, and lattice gantries,
  while preserving AutoCast's bespoke 5-layer Chinese papercut shadow-puppet theatre, 8-role
  articulated chibi workers, spoked 35mm broadcast terminals, and OPL mascots.
- Bakes analytical raycast Vertex-Color AO (`Color` -> glTF `COLOR_0`) into meshes for authentic
  miniature scale-model crevice depth with zero PNG texture bloat.

Coordinate convention:
- Build each asset resting on Blender Z = 0, facing -Y (front), +Z up.
- Export with `export_yup=True` so in Three.js it rests on Y = 0, faces +Z, +Y up.
"""
import colorsys
import math
import os
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CC0_DIR = os.path.join(ROOT_DIR, "assets-src", "cc0")
OUT_DIR = os.path.join(ROOT_DIR, "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


def _hemisphere_samples(count=16):
    """Deterministic golden-angle hemisphere directions in tangent space (+Z up)."""
    dirs = []
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(count):
        z = (i + 0.5) / count
        r = math.sqrt(max(0.0, 1.0 - z * z))
        theta = golden * i
        dirs.append(Vector((math.cos(theta) * r, math.sin(theta) * r, z)).normalized())
    return dirs


_HEMI_DIRS = _hemisphere_samples(16)


def bake_vertex_ao(obj, strength=0.27, max_dist=0.50):
    """
    Bake analytical raycast Vertex-Color AO (`Color` -> glTF `COLOR_0`) directly into mesh
    corners for zero-texture-overhead miniature contact and crevice depth.
    """
    if obj is None or obj.type != "MESH":
        return
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(obj, depsgraph)
    mesh = obj.data
    n_verts = len(mesh.vertices)
    if n_verts == 0:
        return
    ao_vals = [1.0] * n_verts

    for i, v in enumerate(mesh.vertices):
        n = v.normal.normalized()
        if n.length_squared < 1e-6:
            continue
        up = Vector((0.0, 0.0, 1.0)) if abs(n.z) < 0.92 else Vector((1.0, 0.0, 0.0))
        t1 = n.cross(up).normalized()
        t2 = n.cross(t1).normalized()
        origin = v.co + n * 0.0045
        hits = 0.0
        for d in _HEMI_DIRS:
            wdir = (t1 * d.x + t2 * d.y + n * d.z).normalized()
            loc, _norm, _idx, dist = bvh.ray_cast(origin, wdir, max_dist)
            if loc is not None and dist is not None:
                hits += 1.0 - (dist / max_dist) * 0.65
        occ = min(1.0, hits / len(_HEMI_DIRS))
        ao_vals[i] = max(0.64, 1.0 - occ * strength)

    while len(mesh.color_attributes) > 0:
        mesh.color_attributes.remove(mesh.color_attributes[0])
    attr = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")
    for poly in mesh.polygons:
        for loop_idx in poly.loop_indices:
            v_idx = mesh.loops[loop_idx].vertex_index
            c = ao_vals[v_idx]
            attr.data[loop_idx].color = (c, c, c, 1.0)
    mesh.color_attributes.active_color = attr
    mesh.color_attributes.render_color_index = 0


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def get_bsdf(mat):
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    return bsdf


def make_mat(name, color, roughness=0.52, metallic=0.0, emission=None, emission_strength=0.0, coat=0.0):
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


def studio_palette():
    """Unified Nordic-Ash, Satin Alabaster & Brushed Titanium Craft-Broadcast Studio PBR palette."""
    return {
        "alabaster": make_mat("StudioAlabaster", (0.945, 0.955, 0.970), roughness=0.46, coat=0.16),
        "porcelain": make_mat("StudioPorcelain", (0.975, 0.980, 0.988), roughness=0.30, coat=0.32),
        "cool_stone": make_mat("StudioStone", (0.855, 0.878, 0.908), roughness=0.54, coat=0.08),
        "pale_ash": make_mat("StudioNordicAsh", (0.735, 0.700, 0.645), roughness=0.52, coat=0.08),
        "ash_trim": make_mat("StudioAshTrim", (0.545, 0.515, 0.475), roughness=0.56),
        "dove_slate": make_mat("StudioDoveSlate", (0.49, 0.55, 0.63), roughness=0.50, metallic=0.08),
        "slate_metal": make_mat("StudioSlateMetal", (0.39, 0.45, 0.53), roughness=0.34, metallic=0.58),
        "graphite": make_mat("StudioGraphite", (0.19, 0.23, 0.29), roughness=0.46, metallic=0.18),
        "obsidian": make_mat("StudioObsidian", (0.12, 0.15, 0.20), roughness=0.42, metallic=0.15),
        "smoked_glass": make_mat("StudioSmokedGlass", (0.11, 0.16, 0.23), roughness=0.11, coat=0.86),
        "frosted_glass": make_mat("StudioFrostedGlass", (0.80, 0.86, 0.92), roughness=0.16, coat=0.75),
        "titanium": make_mat("StudioTitanium", (0.77, 0.80, 0.85), roughness=0.23, metallic=0.82),
        "rotor": make_mat("StudioRotor", (0.84, 0.87, 0.91), roughness=0.24, metallic=0.74),
        "upholstery": make_mat("StudioUpholstery", (0.31, 0.37, 0.45), roughness=0.72),
        "cushion_teal": make_mat("StudioCushionTeal", (0.24, 0.52, 0.47), roughness=0.70),
        "book_slate": make_mat("BookSlate", (0.27, 0.43, 0.58), roughness=0.72),
        "book_sage": make_mat("BookSage", (0.26, 0.52, 0.43), roughness=0.72),
        "book_coral": make_mat("BookCoral", (0.76, 0.41, 0.33), roughness=0.72),
        "book_ochre": make_mat("BookOchre", (0.82, 0.66, 0.38), roughness=0.72),
        "paper_cream": make_mat("PaperCream", (0.97, 0.95, 0.91), roughness=0.78),
        "bark": make_mat("StudioBark", (0.37, 0.35, 0.33), roughness=0.78),
        "soil": make_mat("StudioSoil", (0.21, 0.23, 0.26), roughness=0.88),
        "foliage_deep": make_mat("LeafDeep", (0.20, 0.41, 0.33), roughness=0.70),
        "foliage_mid": make_mat("LeafMid", (0.27, 0.50, 0.40), roughness=0.68),
        "foliage_light": make_mat("LeafLight", (0.36, 0.58, 0.46), roughness=0.66),
    }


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


def add_bevel(obj, width=0.016, segments=3):
    mod = obj.modifiers.new(name="Bevel", type="BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(30)


def add_box(name, size, loc=(0, 0, 0), rot=(0, 0, 0), mat=None, bevel=0.014, segs=2, smooth=True):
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


def add_cyl(name, radius, depth, loc=(0, 0, 0), rot=(0, 0, 0), verts=22, mat=None, bevel=0.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    if bevel > 0:
        add_bevel(obj, width=bevel, segments=2)
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


def add_cone(name, r1, r2, depth, loc=(0, 0, 0), rot=(0, 0, 0), verts=20, mat=None):
    bpy.ops.mesh.primitive_cone_add(
        vertices=verts, radius1=r1, radius2=r2, depth=depth, location=loc, rotation=rot
    )
    obj = bpy.context.active_object
    obj.name = name
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


def add_sphere(name, radius, loc=(0, 0, 0), scale=(1, 1, 1), rot=(0, 0, 0), segs=22, rings=14, mat=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segs, ring_count=rings, radius=radius, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


def add_torus(name, major_r, minor_r, loc=(0, 0, 0), rot=(0, 0, 0), major_segs=24, minor_segs=10, mat=None):
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major_r,
        minor_radius=minor_r,
        major_segments=major_segs,
        minor_segments=minor_segs,
        location=loc,
        rotation=rot,
    )
    obj = bpy.context.active_object
    obj.name = name
    if mat:
        assign_mat(obj, mat)
    smooth_shade(obj)
    return obj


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


def join_objects(objs, name):
    objs = [o for o in objs if o is not None and o.type == "MESH"]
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


def purge_images_and_unused_materials():
    """Ensure exported GLBs use pure PBR materials + vertex AO with zero embedded texture bloat."""
    for img in list(bpy.data.images):
        bpy.data.images.remove(img)
    for mat in list(bpy.data.materials):
        if mat.users == 0:
            bpy.data.materials.remove(mat)


def export_glb(filename):
    purge_images_and_unused_materials()
    path = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_normals=True,
        export_vertex_color="ACTIVE",
        export_materials="EXPORT",
        export_draco_mesh_compression_enable=False,
    )
    size_kb = os.path.getsize(path) / 1024
    print(f"EXPORTED {filename}: {size_kb:.1f} KB")


def import_cc0_meshes(rel_path):
    """Import a CC0 `.glb` from `factory-3d/assets-src/cc0/` and bake world transforms onto its meshes."""
    before_objs = set(bpy.data.objects)
    before_imgs = set(bpy.data.images)
    full_path = os.path.join(CC0_DIR, rel_path)
    bpy.ops.import_scene.gltf(filepath=full_path)
    bpy.context.view_layer.update()

    new_objs = [o for o in bpy.data.objects if o not in before_objs]
    new_imgs = [im for im in bpy.data.images if im not in before_imgs and im.size[0] > 0]
    atlas_img = new_imgs[0] if new_imgs else None

    meshes = []
    empties = []
    for o in new_objs:
        if o.type == "MESH":
            mw = o.matrix_world.copy()
            o.parent = None
            o.matrix_world = mw
            meshes.append(o)
        else:
            empties.append(o)

    for e in empties:
        bpy.data.objects.remove(e, do_unlink=True)

    if meshes:
        bpy.ops.object.select_all(action="DESELECT")
        for m in meshes:
            m.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    return meshes, atlas_img


def transform_meshes(meshes, scale=(1.0, 1.0, 1.0), rot=(0.0, 0.0, 0.0), loc=(0.0, 0.0, 0.0), center_xy=False, ground_z=False):
    """Deterministically center/ground, scale, rotate, and place imported CC0 mesh groups."""
    if not meshes:
        return
    if isinstance(scale, (int, float)):
        scale = (float(scale), float(scale), float(scale))

    pts = [m.matrix_world @ Vector(c) for m in meshes for c in m.bound_box]
    min_x = min(p.x for p in pts)
    max_x = max(p.x for p in pts)
    min_y = min(p.y for p in pts)
    max_y = max(p.y for p in pts)
    min_z = min(p.z for p in pts)

    dx = -0.5 * (min_x + max_x) if center_xy else 0.0
    dy = -0.5 * (min_y + max_y) if center_xy else 0.0
    dz = -min_z if ground_z else 0.0

    mat_shift = Matrix.Translation(Vector((dx, dy, dz)))
    mat_scale = Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    mat_rot = Euler(rot, "XYZ").to_matrix().to_4x4()
    mat_loc = Matrix.Translation(Vector(loc))
    xform = mat_loc @ mat_rot @ mat_scale @ mat_shift

    for m in meshes:
        m.data.transform(xform)
        m.data.update()
        smooth_shade(m)


def remap_kenney_materials(meshes, pal, custom_overrides=None):
    """Harmonize Kenney material slots into our Nordic-Ash, Alabaster & Brushed Titanium studio palette."""
    slot_map = {
        "wood": pal["pale_ash"],
        "woodDark": pal["ash_trim"],
        "woodBark": pal["bark"],
        "metal": pal["titanium"],
        "metalLight": pal["alabaster"],
        "metalMedium": pal["slate_metal"],
        "metalDark": pal["graphite"],
        "glass": pal["frosted_glass"],
        "carpet": pal["upholstery"],
        "carpetWhite": pal["porcelain"],
        "plant": pal["foliage_mid"],
        "leafsGreen": pal["foliage_mid"],
    }
    if custom_overrides:
        slot_map.update(custom_overrides)

    for m in meshes:
        for i, mat in enumerate(m.data.materials):
            if mat is None:
                m.data.materials[i] = pal["alabaster"]
                continue
            base_name = mat.name.split(".")[0]
            m.data.materials[i] = slot_map.get(base_name, pal["alabaster"])


def remap_kaykit_uv_to_pbr(meshes, atlas_img, classifier_fn):
    """
    Sample each polygon's UV centroid from the KayKit palette atlas, assign exact PBR materials
    via `classifier_fn(obj, poly, r, g, b, hue, sat, val)`, and strip UVs so zero PNGs remain.
    """
    px = list(atlas_img.pixels) if atlas_img is not None else None
    w = atlas_img.size[0] if atlas_img is not None else 0
    h_px = atlas_img.size[1] if atlas_img is not None else 0

    for obj in meshes:
        mesh = obj.data
        uv_layer = mesh.uv_layers.active
        chosen_mats = []
        mat_to_slot = {}
        poly_slot_indices = []

        for poly in mesh.polygons:
            r, g, b = 0.78, 0.80, 0.84
            if px is not None and uv_layer is not None and len(poly.loop_indices) > 0:
                u = sum(uv_layer.data[li].uv.x for li in poly.loop_indices) / len(poly.loop_indices)
                v_uv = sum(uv_layer.data[li].uv.y for li in poly.loop_indices) / len(poly.loop_indices)
                ix = max(0, min(w - 1, int((u % 1.0) * w)))
                iy = max(0, min(h_px - 1, int((v_uv % 1.0) * h_px)))
                idx = (iy * w + ix) * 4
                r, g, b = px[idx], px[idx + 1], px[idx + 2]

            hue, sat, val = colorsys.rgb_to_hsv(r, g, b)
            target_mat = classifier_fn(obj, poly, r, g, b, hue, sat, val)
            if target_mat.name not in mat_to_slot:
                mat_to_slot[target_mat.name] = len(chosen_mats)
                chosen_mats.append(target_mat)
            poly_slot_indices.append(mat_to_slot[target_mat.name])

        mesh.materials.clear()
        for cm in chosen_mats:
            mesh.materials.append(cm)
        for poly, slot_idx in zip(mesh.polygons, poly_slot_indices):
            poly.material_index = slot_idx

        while len(mesh.uv_layers) > 0:
            mesh.uv_layers.remove(mesh.uv_layers[0])


def _classify_kaykit_furniture(pal, _obj, poly, r, g, b, hue, sat, val):
    """Map KayKit Furniture Bits UV swatches to Nordic Ash, Alabaster, Titanium & editorial books."""
    if sat < 0.14:
        if val > 0.78:
            return pal["alabaster"]
        if val > 0.48:
            return pal["titanium"]
        return pal["graphite"]
    if 0.22 <= hue <= 0.46 and g > r:
        return pal["book_sage"]
    if 0.47 <= hue <= 0.72 and b > r:
        return pal["book_slate"]
    if 0.08 <= hue < 0.22 and val > 0.64:
        return pal["book_ochre"]
    if sat > 0.56 and r > 0.64 and g < 0.38:
        return pal["book_coral"]
    if val >= 0.64:
        return pal["pale_ash"]
    if val <= 0.52:
        return pal["dove_slate"] if (int(abs(poly.center.x * 17 + poly.center.z * 23)) % 2 == 0) else pal["ash_trim"]
    return pal["ash_trim"]


def _make_fan_rotor(name, cx, cy, cz, radius, m_hub, m_blade, blade_count=6):
    parts = [
        add_cyl(f"{name}_Hub", radius * 0.34, 0.038, loc=(cx, cy, cz), verts=16, mat=m_hub, bevel=0.005),
    ]
    for bi in range(blade_count):
        ang = bi * (2.0 * math.pi / blade_count)
        bx = cx + math.cos(ang) * radius * 0.56
        by = cy + math.sin(ang) * radius * 0.56
        parts.append(
            add_box(
                f"{name}_B{bi}",
                (radius * 0.62, radius * 0.24, 0.018),
                loc=(bx, by, cz),
                rot=(0.30, 0.0, ang),
                mat=m_blade,
                bevel=0.003,
            )
        )
    rotor = join_objects(parts, name)
    set_origin(rotor, (cx, cy, cz))
    return rotor


# ==============================================================================
# 1. BESPOKE ARTICULATED DOMAIN HEROES (100% Node Parity + Vertex AO + Studio Palette)
# ==============================================================================

def build_worker():
    """
    Articulated 8-choreography chibi studio craft-engineer figurine.
    Preserves exact node names (`LeftLeg`, `RightLeg`, `Torso`, `Head`, `Eyes`, `Hair`,
    `Headset`, `LeftArm`, `RightArm`) and dyeable `WorkerShirt` / `WorkerHair` materials.
    """
    reset_scene()
    m_shirt = make_mat("WorkerShirt", (0.29, 0.50, 0.66), roughness=0.66, coat=0.06)
    m_apron = make_mat("WorkerApron", (0.95, 0.96, 0.975), roughness=0.68, coat=0.05)
    m_titanium = make_mat("WorkerBadge", (0.79, 0.82, 0.87), roughness=0.22, metallic=0.84)
    m_skin = make_mat("WorkerSkin", (0.97, 0.84, 0.74), roughness=0.68, coat=0.05)
    m_hair = make_mat("WorkerHair", (0.20, 0.21, 0.24), roughness=0.76)
    m_pants = make_mat("WorkerPants", (0.21, 0.25, 0.31), roughness=0.74)
    m_shoe = make_mat("WorkerShoe", (0.91, 0.93, 0.96), roughness=0.54)
    m_sole = make_mat("WorkerSole", (0.33, 0.38, 0.45), roughness=0.70)
    m_eye = make_mat("WorkerEye", (0.09, 0.10, 0.12), roughness=0.10, coat=0.85)
    m_spark = make_mat("WorkerEyeSpark", (1.0, 1.0, 1.0), roughness=0.06, emission=(1.0, 1.0, 1.0), emission_strength=0.55)
    m_cheek = make_mat("WorkerCheek", (0.93, 0.62, 0.60), roughness=0.74)
    m_hs_band = make_mat("HeadsetBand", (0.76, 0.80, 0.85), roughness=0.24, metallic=0.78)
    m_hs_cup = make_mat("HeadsetCup", (0.20, 0.24, 0.30), roughness=0.40, metallic=0.25)

    left_leg = join_objects(
        [
            add_cyl("LegLMesh", 0.056, 0.18, loc=(-0.072, 0.0, 0.13), verts=16, mat=m_pants),
            add_sphere("ShoeL", 0.063, loc=(-0.072, -0.030, 0.040), scale=(0.95, 1.30, 0.58), segs=16, rings=10, mat=m_shoe),
            add_cyl("SoleL", 0.059, 0.020, loc=(-0.072, -0.028, 0.012), verts=14, mat=m_sole),
        ],
        "LeftLeg",
    )
    set_origin(left_leg, (-0.072, 0.0, 0.21))
    bake_vertex_ao(left_leg, strength=0.20, max_dist=0.22)

    right_leg = join_objects(
        [
            add_cyl("LegRMesh", 0.056, 0.18, loc=(0.072, 0.0, 0.13), verts=16, mat=m_pants),
            add_sphere("ShoeR", 0.063, loc=(0.072, -0.030, 0.040), scale=(0.95, 1.30, 0.58), segs=16, rings=10, mat=m_shoe),
            add_cyl("SoleR", 0.059, 0.020, loc=(0.072, -0.028, 0.012), verts=14, mat=m_sole),
        ],
        "RightLeg",
    )
    set_origin(right_leg, (0.072, 0.0, 0.21))
    bake_vertex_ao(right_leg, strength=0.20, max_dist=0.22)

    t_parts = [
        add_sphere("BodyCore", 0.155, loc=(0.0, 0.0, 0.35), scale=(1.02, 0.88, 1.15), segs=20, rings=14, mat=m_shirt),
        add_box("Apron", (0.205, 0.042, 0.215), loc=(0.0, -0.122, 0.32), mat=m_apron, bevel=0.016),
        add_box("ApronPocket", (0.12, 0.025, 0.085), loc=(0.0, -0.139, 0.285), mat=m_shirt, bevel=0.008),
        add_cyl("BadgePin", 0.019, 0.016, loc=(0.058, -0.140, 0.385), rot=(math.radians(90), 0, 0), verts=14, mat=m_titanium),
        add_cyl("Collar", 0.090, 0.052, loc=(0.0, 0.0, 0.49), verts=16, mat=m_apron),
    ]
    torso = join_objects(t_parts, "Torso")
    set_origin(torso, (0.0, 0.0, 0.21))
    bake_vertex_ao(torso, strength=0.22, max_dist=0.26)

    h_parts = [
        add_sphere("HeadBall", 0.152, loc=(0.0, 0.0, 0.642), scale=(1.05, 1.0, 0.98), segs=24, rings=16, mat=m_skin),
        add_sphere("EarL", 0.032, loc=(-0.151, 0.01, 0.636), scale=(0.55, 0.85, 1.0), segs=12, rings=8, mat=m_skin),
        add_sphere("EarR", 0.032, loc=(0.151, 0.01, 0.636), scale=(0.55, 0.85, 1.0), segs=12, rings=8, mat=m_skin),
        add_sphere("Nose", 0.018, loc=(0.0, -0.149, 0.628), scale=(0.9, 0.8, 0.75), segs=10, rings=8, mat=m_skin),
        add_sphere("CheekL", 0.026, loc=(-0.088, -0.125, 0.614), scale=(1.0, 0.35, 0.65), segs=10, rings=8, mat=m_cheek),
        add_sphere("CheekR", 0.026, loc=(0.088, -0.125, 0.614), scale=(1.0, 0.35, 0.65), segs=10, rings=8, mat=m_cheek),
    ]
    head = join_objects(h_parts, "Head")
    set_origin(head, (0.0, 0.0, 0.51))
    bake_vertex_ao(head, strength=0.16, max_dist=0.22)

    eyes = join_objects(
        [
            add_sphere("EyeL", 0.0195, loc=(-0.053, -0.140, 0.650), segs=14, rings=10, mat=m_eye),
            add_sphere("EyeR", 0.0195, loc=(0.053, -0.140, 0.650), segs=14, rings=10, mat=m_eye),
            add_sphere("CatchL", 0.0065, loc=(-0.047, -0.155, 0.657), segs=8, rings=6, mat=m_spark),
            add_sphere("CatchR", 0.0065, loc=(0.059, -0.155, 0.657), segs=8, rings=6, mat=m_spark),
        ],
        "Eyes",
    )
    set_origin(eyes, (0.0, -0.140, 0.650))

    hair = join_objects(
        [
            add_sphere("HairMain", 0.161, loc=(0.0, 0.026, 0.698), scale=(1.05, 1.03, 0.74), segs=20, rings=12, mat=m_hair),
            add_sphere("HairFringe", 0.086, loc=(-0.048, -0.098, 0.738), scale=(1.32, 0.65, 0.56), segs=14, rings=8, mat=m_hair),
            add_sphere("HairTuft", 0.043, loc=(0.03, 0.02, 0.795), scale=(0.65, 0.85, 1.15), segs=10, rings=8, mat=m_hair),
        ],
        "Hair",
    )
    set_origin(hair, (0.0, 0.0, 0.642))
    bake_vertex_ao(hair, strength=0.18, max_dist=0.22)

    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.165, minor_radius=0.014, major_segments=22, minor_segments=8,
        location=(0.0, 0.0, 0.662), rotation=(math.radians(90), 0.0, 0.0),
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

    cup_l = add_cyl("CupL", 0.044, 0.036, loc=(-0.165, 0.0, 0.642), rot=(0, math.radians(90), 0), verts=14, mat=m_hs_cup, bevel=0.006)
    cup_r = add_cyl("CupR", 0.044, 0.036, loc=(0.165, 0.0, 0.642), rot=(0, math.radians(90), 0), verts=14, mat=m_hs_cup, bevel=0.006)
    headset = join_objects([band, cup_l, cup_r], "Headset")
    set_origin(headset, (0.0, 0.0, 0.642))

    left_arm = join_objects(
        [
            add_cyl("SleeveL", 0.046, 0.18, loc=(-0.185, -0.02, 0.35), rot=(0.25, 0.0, 0.12), verts=14, mat=m_shirt),
            add_sphere("HandL", 0.043, loc=(-0.195, -0.05, 0.255), segs=12, rings=10, mat=m_skin),
        ],
        "LeftArm",
    )
    set_origin(left_arm, (-0.18, 0.0, 0.42))

    right_arm = join_objects(
        [
            add_cyl("SleeveR", 0.046, 0.18, loc=(0.185, -0.02, 0.35), rot=(0.25, 0.0, -0.12), verts=14, mat=m_shirt),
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
    """
    AutoCast's signature 5-layer Chinese shadow-puppet diorama (`papercut_theatre.glb`).
    Harmonizes outer showcase cabinet into Anodized Graphite, Pale Nordic Ash & Brushed Titanium
    so the vibrant multi-layer Chinese papercut silhouettes pop like a gallery centerpiece.
    """
    reset_scene()
    pal = studio_palette()
    m_frame = pal["graphite"]
    m_ash = pal["pale_ash"]
    m_titanium = pal["titanium"]
    m_sky = make_mat("TheatreSky", (0.12, 0.24, 0.36), roughness=0.80)
    m_mountain = make_mat("PaperMountain", (0.22, 0.45, 0.58), roughness=0.78)
    m_gold_arch = make_mat("PaperGold", (0.93, 0.74, 0.43), roughness=0.74)
    m_boat = make_mat("PaperBoat", (0.97, 0.91, 0.78), roughness=0.72)
    m_coral = make_mat("PaperCoral", (0.89, 0.44, 0.34), roughness=0.74)
    m_moon = make_mat("PaperMoon", (1.0, 0.95, 0.78), roughness=0.45, emission=(1.0, 0.90, 0.62), emission_strength=0.92)

    frame_parts = [
        add_box("BasePlinth", (1.48, 0.68, 0.08), loc=(0, 0, 0.04), mat=m_frame, bevel=0.018),
        add_box("BaseAshDeck", (1.44, 0.64, 0.036), loc=(0, 0, 0.095), mat=m_ash, bevel=0.008),
        add_box("BaseTrim", (1.50, 0.70, 0.020), loc=(0, 0, 0.112), mat=m_titanium, bevel=0.004),
        add_box("PillarL", (0.13, 0.54, 0.92), loc=(-0.64, 0.0, 0.56), mat=m_frame, bevel=0.016),
        add_box("PillarR", (0.13, 0.54, 0.92), loc=(0.64, 0.0, 0.56), mat=m_frame, bevel=0.016),
        add_box("Header", (1.48, 0.58, 0.15), loc=(0, 0.0, 1.03), mat=m_frame, bevel=0.018),
        add_box("HeaderCrown", (1.50, 0.60, 0.032), loc=(0, 0.0, 1.11), mat=m_ash, bevel=0.008),
        add_box("TitaniumFrameTop", (1.30, 0.04, 0.036), loc=(0, -0.27, 0.94), mat=m_titanium, bevel=0.006),
        add_box("TitaniumFrameL", (0.036, 0.04, 0.84), loc=(-0.56, -0.27, 0.52), mat=m_titanium, bevel=0.006),
        add_box("TitaniumFrameR", (0.036, 0.04, 0.84), loc=(0.56, -0.27, 0.52), mat=m_titanium, bevel=0.006),
        add_box("SkyBack", (1.20, 0.03, 0.86), loc=(0, 0.24, 0.53), mat=m_sky, bevel=0.004),
    ]
    theatre_frame = join_objects(frame_parts, "TheatreFrame")
    bake_vertex_ao(theatre_frame, strength=0.26, max_dist=0.45)

    moon = join_objects(
        [add_cyl("MoonDisc", 0.108, 0.022, loc=(0.30, 0.20, 0.77), rot=(math.radians(90), 0, 0), verts=24, mat=m_moon)],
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
    bake_vertex_ao(mtn, strength=0.18, max_dist=0.25)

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
    bake_vertex_ao(bridge, strength=0.18, max_dist=0.25)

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


def _make_spoked_reel(name, cx, cy, cz, m_reel, m_titanium):
    parts = [
        add_cyl(f"{name}_Disc", 0.138, 0.042, loc=(cx, cy, cz), rot=(math.radians(90), 0, 0), verts=24, mat=m_reel, bevel=0.005),
        add_cyl(f"{name}_Hub", 0.044, 0.056, loc=(cx, cy, cz), rot=(math.radians(90), 0, 0), verts=14, mat=m_titanium, bevel=0.004),
    ]
    for si in range(3):
        ang = si * (math.pi / 3.0)
        parts.append(
            add_box(
                f"{name}_Spoke{si}",
                (0.24, 0.054, 0.022),
                loc=(cx, cy, cz),
                rot=(0, ang, 0),
                mat=m_titanium,
                bevel=0.003,
            )
        )
    reel = join_objects(parts, name)
    set_origin(reel, (cx, cy, cz))
    return reel


def build_publish_terminal():
    """
    Dual-channel Broadcast Uplink Console (`publish_terminal.glb`).
    Integrates CC0 KayKit `containers_B.glb` precision hardware dock + Satin Alabaster & Graphite
    cabinet + spoked 35mm `ReelL`/`ReelR` + sky-sweeping `DishAssembly`.
    """
    reset_scene()
    pal = studio_palette()
    m_body = pal["alabaster"]
    m_panel = pal["graphite"]
    m_titanium = pal["titanium"]
    m_accent = make_mat("ChannelAccent", (0.85, 0.42, 0.30), roughness=0.32, emission=(0.85, 0.42, 0.30), emission_strength=0.45)
    m_beacon = make_mat("BeaconTip", (0.16, 0.80, 0.56), roughness=0.20, emission=(0.16, 0.85, 0.58), emission_strength=1.4)
    m_reel = pal["slate_metal"]

    mod_m, mod_img = import_cc0_meshes("kaykit/containers_B.glb")
    remap_kaykit_uv_to_pbr(
        mod_m,
        mod_img,
        lambda _o, _p, _r, _g, _b, _h, _s, val: m_titanium if val > 0.60 else pal["dove_slate"],
    )
    transform_meshes(mod_m, scale=(1.56, 1.56, 0.95), loc=(0, 0, 0.06), center_xy=True, ground_z=True)

    cabinet_parts = list(mod_m) + [
        add_box("BasePlinth", (0.90, 0.88, 0.07), loc=(0, 0, 0.035), mat=m_panel, bevel=0.018),
        add_box("CabinetUpper", (0.86, 0.84, 0.68), loc=(0, 0, 0.54), mat=m_body, bevel=0.032, segs=3),
        add_box("CabinetTopDeck", (0.84, 0.82, 0.036), loc=(0, 0, 0.885), mat=m_panel, bevel=0.010),
        add_box("ConsoleDeck", (0.80, 0.32, 0.14), loc=(0, -0.22, 0.90), rot=(0.35, 0, 0), mat=m_panel, bevel=0.015),
        add_cyl("Knob1", 0.040, 0.045, loc=(-0.22, -0.28, 0.96), rot=(0.35, 0, 0), verts=16, mat=m_titanium, bevel=0.005),
        add_cyl("Knob2", 0.040, 0.045, loc=(0.0, -0.28, 0.96), rot=(0.35, 0, 0), verts=16, mat=m_titanium, bevel=0.005),
        add_cyl("Knob3", 0.040, 0.045, loc=(0.22, -0.28, 0.96), rot=(0.35, 0, 0), verts=16, mat=m_titanium, bevel=0.005),
        add_cyl("Mast", 0.030, 0.54, loc=(0.24, 0.22, 1.17), verts=16, mat=m_titanium),
        add_box("AccentFrontStrip", (0.76, 0.045, 0.055), loc=(0, -0.415, 0.81), mat=m_accent, bevel=0.010),
        add_box("AccentSideL", (0.035, 0.72, 0.048), loc=(-0.425, 0, 0.81), mat=m_accent, bevel=0.008),
        add_box("AccentSideR", (0.035, 0.72, 0.048), loc=(0.425, 0, 0.81), mat=m_accent, bevel=0.008),
    ]
    cab = join_objects(cabinet_parts, "TerminalCabinet")
    bake_vertex_ao(cab, strength=0.28, max_dist=0.46)

    _make_spoked_reel("ReelL", -0.22, 0.04, 1.04, m_reel, m_titanium)
    _make_spoked_reel("ReelR", 0.09, 0.04, 1.04, m_reel, m_titanium)

    bpy.ops.mesh.primitive_uv_sphere_add(segments=22, ring_count=12, radius=0.22, location=(0.24, 0.20, 1.50))
    dish = bpy.context.active_object
    bm = bmesh.new()
    bm.from_mesh(dish.data)
    to_del = [v for v in bm.verts if v.co.z > 0.02]
    bmesh.ops.delete(bm, geom=to_del, context="VERTS")
    bm.to_mesh(dish.data)
    bm.free()
    dish.rotation_euler = Euler((-0.55, 0.25, 0), "XYZ")
    assign_mat(dish, m_titanium)
    smooth_shade(dish)

    beacon = add_sphere("BeaconSphere", 0.066, loc=(0.24, 0.12, 1.66), segs=16, rings=10, mat=m_beacon)
    dish_asm = join_objects([dish, beacon], "DishAssembly")
    set_origin(dish_asm, (0.24, 0.22, 1.44))

    export_glb("publish_terminal.glb")


def build_ledger_owl():
    """Snowy-Slate Ledger Owl Guardian mascot with brushed titanium spectacles & emerald scarf."""
    reset_scene()
    m_plumage = make_mat("OwlPlumage", (0.41, 0.45, 0.51), roughness=0.72)
    m_wing = make_mat("OwlWing", (0.29, 0.33, 0.39), roughness=0.70)
    m_belly = make_mat("OwlBelly", (0.94, 0.95, 0.97), roughness=0.74)
    m_scarf = make_mat("OwlScarf", (0.14, 0.58, 0.46), roughness=0.66)
    m_gold = make_mat("OwlEyeGold", (0.98, 0.78, 0.24), roughness=0.16, emission=(0.98, 0.75, 0.20), emission_strength=0.45)
    m_pupil = make_mat("OwlPupil", (0.08, 0.09, 0.11), roughness=0.10)
    m_beak = make_mat("OwlBeak", (0.36, 0.40, 0.46), roughness=0.36, metallic=0.22)
    m_titanium = make_mat("OwlSpecs", (0.80, 0.84, 0.89), roughness=0.22, metallic=0.84)

    talons = [
        add_sphere(f"Talon_{sx}", 0.036, loc=(sx, -0.025, 0.024), scale=(0.8, 1.35, 0.55), segs=12, rings=8, mat=m_beak)
        for sx in (-0.055, 0.055)
    ]
    body_parts = talons + [
        add_sphere("BodyMain", 0.148, loc=(0.0, 0.0, 0.168), scale=(1.02, 0.93, 1.15), segs=20, rings=14, mat=m_plumage),
        add_sphere("BellyPatch", 0.120, loc=(0.0, -0.043, 0.158), scale=(0.88, 0.75, 1.04), segs=18, rings=12, mat=m_belly),
        add_box("TailFeathers", (0.11, 0.10, 0.035), loc=(0.0, 0.132, 0.08), rot=(-0.38, 0, 0), mat=m_wing, bevel=0.008),
        add_cyl("CollarRing", 0.115, 0.036, loc=(0.0, -0.005, 0.278), verts=18, mat=m_scarf, bevel=0.007),
    ]
    owl_body = join_objects(body_parts, "OwlBody")
    set_origin(owl_body, (0.0, 0.0, 0.0))
    bake_vertex_ao(owl_body, strength=0.22, max_dist=0.25)

    wing_l = join_objects(
        [add_sphere("WingLMesh", 0.106, loc=(-0.150, 0.01, 0.166), scale=(0.34, 0.78, 1.22), rot=(0.12, 0.0, 0.16), segs=14, rings=10, mat=m_wing)],
        "OwlWingL",
    )
    set_origin(wing_l, (-0.126, 0.01, 0.248))

    wing_r = join_objects(
        [add_sphere("WingRMesh", 0.106, loc=(0.150, 0.01, 0.166), scale=(0.34, 0.78, 1.22), rot=(0.12, 0.0, -0.16), segs=14, rings=10, mat=m_wing)],
        "OwlWingR",
    )
    set_origin(wing_r, (0.126, 0.01, 0.248))

    head_parts = [
        add_sphere("HeadDome", 0.136, loc=(0.0, -0.005, 0.380), scale=(1.08, 0.96, 0.94), segs=20, rings=14, mat=m_plumage),
        add_sphere("FaceDiscL", 0.063, loc=(-0.053, -0.089, 0.382), scale=(1.0, 0.45, 0.95), segs=14, rings=10, mat=m_belly),
        add_sphere("FaceDiscR", 0.063, loc=(0.053, -0.089, 0.382), scale=(1.0, 0.45, 0.95), segs=14, rings=10, mat=m_belly),
        add_cone("TuftL", 0.036, 0.006, 0.095, loc=(-0.099, -0.01, 0.488), rot=(0.12, -0.38, 0), verts=12, mat=m_wing),
        add_cone("TuftR", 0.036, 0.006, 0.095, loc=(0.099, -0.01, 0.488), rot=(0.12, 0.38, 0), verts=12, mat=m_wing),
        add_cone("Beak", 0.026, 0.004, 0.063, loc=(0.0, -0.137, 0.355), rot=(math.radians(102), 0, 0), verts=12, mat=m_beak),
        add_torus("SpecL", 0.043, 0.005, loc=(-0.053, -0.120, 0.384), rot=(math.radians(90), 0, 0), major_segs=18, minor_segs=6, mat=m_titanium),
        add_torus("SpecR", 0.043, 0.005, loc=(0.053, -0.120, 0.384), rot=(math.radians(90), 0, 0), major_segs=18, minor_segs=6, mat=m_titanium),
    ]
    owl_head = join_objects(head_parts, "OwlHead")
    set_origin(owl_head, (0.0, 0.0, 0.288))
    bake_vertex_ao(owl_head, strength=0.18, max_dist=0.22)

    owl_eyes = join_objects(
        [
            add_sphere("OwlIrisL", 0.034, loc=(-0.053, -0.113, 0.384), scale=(1.0, 0.55, 1.0), segs=12, rings=10, mat=m_gold),
            add_sphere("OwlIrisR", 0.034, loc=(0.053, -0.113, 0.384), scale=(1.0, 0.55, 1.0), segs=12, rings=10, mat=m_gold),
            add_sphere("OwlPupilL", 0.018, loc=(-0.053, -0.127, 0.384), scale=(1.0, 0.5, 1.0), segs=10, rings=8, mat=m_pupil),
            add_sphere("OwlPupilR", 0.018, loc=(0.053, -0.127, 0.384), scale=(1.0, 0.5, 1.0), segs=10, rings=8, mat=m_pupil),
        ],
        "OwlEyes",
    )
    set_origin(owl_eyes, (0.0, -0.115, 0.384))

    parent_keep_transform(owl_eyes, owl_head)
    parent_keep_transform(owl_head, owl_body)
    parent_keep_transform(wing_l, owl_body)
    parent_keep_transform(wing_r, owl_body)
    export_glb("ledger_owl.glb")


def build_xunxun_rabbit():
    """Snow-Alabaster Xunxun Corridor Courier Rabbit mascot with Vertex AO."""
    reset_scene()
    m_fur = make_mat("BunnyFur", (0.96, 0.965, 0.98), roughness=0.72)
    m_ear_in = make_mat("BunnyPink", (0.93, 0.68, 0.71), roughness=0.74)
    m_scarf = make_mat("BunnyScarf", (0.88, 0.48, 0.32), roughness=0.66)
    m_eye = make_mat("BunnyEye", (0.09, 0.10, 0.12), roughness=0.10, coat=0.82)

    body = join_objects(
        [
            add_sphere("TorsoOval", 0.122, loc=(0.0, 0.02, 0.136), scale=(0.92, 1.28, 0.90), segs=20, rings=14, mat=m_fur),
            add_sphere("CottonTail", 0.048, loc=(0.0, 0.176, 0.156), segs=14, rings=10, mat=m_fur),
            add_cyl("Neckerchief", 0.080, 0.032, loc=(0.0, -0.085, 0.176), rot=(0.45, 0, 0), verts=16, mat=m_scarf, bevel=0.006),
        ],
        "RabbitBody",
    )
    set_origin(body, (0.0, 0.02, 0.12))
    bake_vertex_ao(body, strength=0.20, max_dist=0.24)

    fore_legs = join_objects(
        [
            add_cyl("ForeL", 0.029, 0.10, loc=(-0.052, -0.078, 0.052), verts=12, mat=m_fur),
            add_cyl("ForeR", 0.029, 0.10, loc=(0.052, -0.078, 0.052), verts=12, mat=m_fur),
            add_sphere("PawFL", 0.032, loc=(-0.052, -0.088, 0.018), scale=(0.9, 1.2, 0.55), segs=12, rings=8, mat=m_fur),
            add_sphere("PawFR", 0.032, loc=(0.052, -0.088, 0.018), scale=(0.9, 1.2, 0.55), segs=12, rings=8, mat=m_fur),
        ],
        "ForeLegs",
    )
    set_origin(fore_legs, (0.0, -0.078, 0.10))

    hind_legs = join_objects(
        [
            add_sphere("HaunchL", 0.054, loc=(-0.064, 0.085, 0.078), scale=(0.75, 1.1, 0.95), segs=14, rings=10, mat=m_fur),
            add_sphere("HaunchR", 0.054, loc=(0.064, 0.085, 0.078), scale=(0.75, 1.1, 0.95), segs=14, rings=10, mat=m_fur),
            add_sphere("PawHL", 0.038, loc=(-0.064, 0.065, 0.020), scale=(0.85, 1.45, 0.5), segs=12, rings=8, mat=m_fur),
            add_sphere("PawHR", 0.038, loc=(0.064, 0.065, 0.020), scale=(0.85, 1.45, 0.5), segs=12, rings=8, mat=m_fur),
        ],
        "HindLegs",
    )
    set_origin(hind_legs, (0.0, 0.085, 0.10))

    head = join_objects(
        [
            add_sphere("BunnySkull", 0.100, loc=(0.0, -0.115, 0.236), scale=(1.03, 1.06, 0.96), segs=20, rings=14, mat=m_fur),
            add_sphere("BunnyCheekL", 0.038, loc=(-0.066, -0.156, 0.213), scale=(0.9, 0.8, 0.75), segs=12, rings=8, mat=m_fur),
            add_sphere("BunnyCheekR", 0.038, loc=(0.066, -0.156, 0.213), scale=(0.9, 0.8, 0.75), segs=12, rings=8, mat=m_fur),
            add_sphere("BunnyNose", 0.017, loc=(0.0, -0.215, 0.230), scale=(1.0, 0.7, 0.75), segs=10, rings=8, mat=m_ear_in),
            add_sphere("BunnyEyeL", 0.018, loc=(-0.057, -0.188, 0.254), segs=12, rings=8, mat=m_eye),
            add_sphere("BunnyEyeR", 0.018, loc=(0.057, -0.188, 0.254), segs=12, rings=8, mat=m_eye),
        ],
        "RabbitHead",
    )
    set_origin(head, (0.0, -0.095, 0.19))

    ear_l = join_objects(
        [
            add_sphere("EarLOuter", 0.038, loc=(-0.045, -0.095, 0.388), scale=(0.68, 0.42, 2.35), rot=(-0.12, -0.14, 0), segs=14, rings=10, mat=m_fur),
            add_sphere("EarLInner", 0.022, loc=(-0.045, -0.104, 0.386), scale=(0.62, 0.28, 1.95), rot=(-0.12, -0.14, 0), segs=10, rings=8, mat=m_ear_in),
        ],
        "EarL",
    )
    set_origin(ear_l, (-0.043, -0.095, 0.308))

    ear_r = join_objects(
        [
            add_sphere("EarROuter", 0.038, loc=(0.045, -0.095, 0.388), scale=(0.68, 0.42, 2.35), rot=(-0.12, 0.14, 0), segs=14, rings=10, mat=m_fur),
            add_sphere("EarRInner", 0.022, loc=(0.045, -0.104, 0.386), scale=(0.62, 0.28, 1.95), rot=(-0.12, 0.14, 0), segs=10, rings=8, mat=m_ear_in),
        ],
        "EarR",
    )
    set_origin(ear_r, (0.043, -0.095, 0.308))

    parent_keep_transform(ear_l, head)
    parent_keep_transform(ear_r, head)
    parent_keep_transform(head, body)
    parent_keep_transform(fore_legs, body)
    parent_keep_transform(hind_legs, body)
    export_glb("xunxun_rabbit.glb")


def build_studio_mic():
    """Satin Graphite & Brushed Titanium broadcast condenser microphone (`studio_mic.glb`)."""
    reset_scene()
    pal = studio_palette()
    m_base = pal["graphite"]
    m_titanium = pal["titanium"]
    m_mesh = pal["slate_metal"]
    m_pop = pal["obsidian"]

    parts = [
        add_cyl("StandBase", 0.20, 0.048, loc=(0, 0, 0.024), verts=24, mat=m_base, bevel=0.010),
        add_cyl("StandCol", 0.024, 0.62, loc=(0, 0, 0.36), verts=16, mat=m_titanium),
        add_cyl("Clutch", 0.040, 0.056, loc=(0, 0, 0.44), verts=16, mat=m_base, bevel=0.006),
        add_cyl("MicBody", 0.062, 0.18, loc=(0, 0, 0.74), verts=20, mat=m_base, bevel=0.008),
        add_cyl("MicGrille", 0.066, 0.14, loc=(0, 0, 0.89), verts=20, mat=m_mesh, bevel=0.010),
        add_sphere("MicCap", 0.066, loc=(0, 0, 0.96), scale=(1, 1, 0.52), segs=18, rings=10, mat=m_titanium),
        add_torus("ShockMount", 0.104, 0.011, loc=(0, 0, 0.76), major_segs=24, minor_segs=8, mat=m_titanium),
        add_cyl("PopArm", 0.010, 0.18, loc=(0.09, -0.09, 0.74), rot=(0.55, 0.6, 0), verts=12, mat=m_titanium),
        add_cyl("PopRing", 0.094, 0.016, loc=(0.0, -0.15, 0.88), rot=(math.radians(90), 0, 0), verts=22, mat=m_pop, bevel=0.004),
    ]
    mic = join_objects(parts, "StudioMic")
    bake_vertex_ao(mic, strength=0.25, max_dist=0.36)
    export_glb("studio_mic.glb")


# ==============================================================================
# 2. CC0 1.0 UPGRADED EXISTING ASSETS (`bookshelf.glb`, `desk_lamp.glb`, `gpu_tower.glb`)
# ==============================================================================

def build_bookshelf():
    """
    CC0 Literature Archive Bookcase (`bookshelf.glb`):
    - Lower storage credenza: CC0 Kenney `bookcaseClosedWide.glb` (`1.24m` wide x `0.56m` tall)
    - Upper decorated multi-tier shelf: CC0 KayKit `shelf_B_large_decorated.glb` (`1.24m` wide)
    - Top & middle scholarly volume sets: CC0 KayKit `book_set.glb`
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    base_m, _ = import_cc0_meshes("kenney/bookcaseClosedWide.glb")
    remap_kenney_materials(base_m, pal, {"wood": pal["alabaster"], "metal": pal["titanium"]})
    transform_meshes(base_m, scale=(1.55, 1.50, 0.72), loc=(0.0, 0.0, 0.0), center_xy=True, ground_z=True)
    parts.extend(base_m)

    shelf_m, shelf_img = import_cc0_meshes("kaykit/shelf_B_large_decorated.glb")
    remap_kaykit_uv_to_pbr(shelf_m, shelf_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(shelf_m, scale=(0.62, 0.74, 0.96), loc=(0.0, 0.01, 0.568), center_xy=True, ground_z=True)
    parts.extend(shelf_m)

    books_m, books_img = import_cc0_meshes("kaykit/book_set.glb")
    remap_kaykit_uv_to_pbr(books_m, books_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(books_m, scale=0.46, loc=(-0.28, -0.02, 1.352), center_xy=True, ground_z=True)
    parts.extend(books_m)

    plant_m, _ = import_cc0_meshes("kenney/plantSmall1.glb")
    remap_kenney_materials(plant_m, pal, {"wood": pal["cool_stone"], "plant": pal["foliage_mid"]})
    transform_meshes(plant_m, scale=1.55, loc=(0.38, -0.02, 1.352), center_xy=True, ground_z=True)
    parts.extend(plant_m)

    shelf_all = join_objects(parts, "Bookshelf")
    bake_vertex_ao(shelf_all, strength=0.28, max_dist=0.48)
    export_glb("bookshelf.glb")


def build_desk_lamp():
    """
    CC0 KayKit `lamp_table.glb` studio desk lamp (`desk_lamp.glb`, `0.42m` tall)
    with dynamic `LampBulb` material slot preserved for day/night emissive lighting.
    """
    reset_scene()
    pal = studio_palette()
    m_bulb = make_mat(
        "LampBulb",
        (1.0, 0.91, 0.72),
        roughness=0.18,
        emission=(1.0, 0.85, 0.56),
        emission_strength=1.25,
    )

    lamp_m, lamp_img = import_cc0_meshes("kaykit/lamp_table.glb")

    def classify_lamp(_obj, poly, _r, _g, _b, _h, sat, val):
        # Upper lamp shade faces vs stem/base
        if poly.center.z > 0.48:
            if poly.normal.z < -0.35:
                return m_bulb
            return pal["graphite"] if sat > 0.25 else pal["alabaster"]
        return pal["titanium"] if val > 0.45 else pal["graphite"]

    remap_kaykit_uv_to_pbr(lamp_m, lamp_img, classify_lamp)
    transform_meshes(lamp_m, scale=(0.34, 0.34, 0.41), loc=(0.0, 0.0, 0.0), center_xy=True, ground_z=True)
    bulb = add_sphere("InnerBulb", 0.044, loc=(0.0, 0.0, 0.25), segs=14, rings=10, mat=m_bulb)

    lamp_all = join_objects(lamp_m + [bulb], "DeskLamp")
    bake_vertex_ao(lamp_all, strength=0.22, max_dist=0.30)
    export_glb("desk_lamp.glb")


def build_gpu_tower():
    """
    Step 6 Liquid-Cooled Render Workstation (`gpu_tower.glb`):
    - Satin Alabaster, Anodized Graphite & Brushed Titanium architectural chassis (`0.64 x 0.80 x 1.40m`)
    - Dual embedded CC0 KayKit `containers_A.glb` modular compute cartridges
    - Articulated 6-blade `TowerRotor` turbine node (replaces crossed primitive box planks in TSX!)
    """
    reset_scene()
    pal = studio_palette()
    m_chassis = pal["alabaster"]
    m_trim = pal["graphite"]
    m_titanium = pal["titanium"]
    m_glass = pal["smoked_glass"]
    m_slate = pal["dove_slate"]

    parts = [
        add_box("BasePlinth", (0.66, 0.82, 0.07), loc=(0, 0, 0.035), mat=m_trim, bevel=0.018),
        add_box("Chassis", (0.62, 0.78, 1.28), loc=(0, 0, 0.71), mat=m_chassis, bevel=0.034, segs=3),
        add_box("FrontRecess", (0.52, 0.06, 1.16), loc=(0, -0.375, 0.71), mat=m_trim, bevel=0.014),
        add_box("SidePanelFrame", (0.03, 0.56, 0.74), loc=(0.305, 0.0, 0.78), mat=m_slate, bevel=0.008),
        add_box("SideGlass", (0.018, 0.50, 0.66), loc=(0.316, 0.0, 0.78), mat=m_glass, bevel=0.003),
        add_cyl("CoolantPipeA", 0.016, 1.10, loc=(-0.23, -0.385, 0.70), verts=12, mat=m_titanium),
        add_cyl("CoolantPipeB", 0.016, 1.10, loc=(0.23, -0.385, 0.70), verts=12, mat=m_titanium),
        add_torus("FanShroud", 0.21, 0.026, loc=(0, 0, 1.385), major_segs=26, minor_segs=10, mat=m_titanium),
    ]
    for idx, cz in enumerate((0.20, 0.36)):
        mod_m, mod_img = import_cc0_meshes("kaykit/containers_A.glb")
        remap_kaykit_uv_to_pbr(
            mod_m,
            mod_img,
            lambda _o, _p, _r, _g, _b, _h, sat, _v: m_slate if sat > 0.20 else m_titanium,
        )
        transform_meshes(mod_m, scale=(0.86, 0.32, 0.62), loc=(0.0, -0.34, cz), center_xy=True, ground_z=True)
        parts.extend(mod_m)

    for fi in range(5):
        parts.append(add_box(f"Fin{fi}", (0.02, 0.42, 0.036), loc=(0.298, 0.0, 0.56 + fi * 0.11), mat=m_titanium, bevel=0.003))

    tower_body = join_objects(parts, "GpuTowerBody")
    bake_vertex_ao(tower_body, strength=0.28, max_dist=0.48)

    _make_fan_rotor("TowerRotor", 0.0, 0.0, 1.392, 0.178, m_titanium, pal["rotor"], blade_count=6)
    export_glb("gpu_tower.glb")


# ==============================================================================
# 3. NEW CC0 1.0 WORKSTATION & ARCHITECTURAL ENSEMBLES (Replacing TSX Boxes)
# ==============================================================================

def build_research_desk():
    """
    Step 1 CC0 Research Workstation Ensemble (`research_desk.glb`, centered at local `[0, 0, 0]`):
    - CC0 Kenney `desk.glb` (`1.64m x 0.82m x 0.48m` tabletop)
    - CC0 Kenney `chairDesk.glb` ergonomic swivel chair angled beside the standing researcher
    - CC0 KayKit `book_set.glb` reference volumes + `pictureframe_standing_A.glb` evidence board
    - CC0 Kenney `plantSmall1.glb` studio succulent
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    desk_m, _ = import_cc0_meshes("kenney/desk.glb")
    remap_kenney_materials(desk_m, pal, {"wood": pal["pale_ash"], "metal": pal["titanium"]})
    transform_meshes(desk_m, scale=(2.24, 2.08, 1.25), loc=(0.0, 0.0, 0.0), center_xy=True, ground_z=True)
    parts.extend(desk_m)

    # Ergonomic desk chair angled cleanly at x = +0.58, y = -0.36 (collision-free from worker at x = -0.10, y = -0.72)
    chair_m, _ = import_cc0_meshes("kenney/chairDesk.glb")
    remap_kenney_materials(chair_m, pal, {"carpet": pal["upholstery"], "metalMedium": pal["titanium"]})
    transform_meshes(chair_m, scale=1.18, rot=(0, 0, math.pi - 0.42), loc=(0.58, -0.38, 0.0), center_xy=True, ground_z=True)
    parts.extend(chair_m)

    # KayKit standing evidence frame on right rear of desk (`x = +0.46, y = +0.18, z = 0.48`)
    frame_m, frame_img = import_cc0_meshes("kaykit/pictureframe_standing_A.glb")
    remap_kaykit_uv_to_pbr(frame_m, frame_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(frame_m, scale=0.68, rot=(0, 0, -0.24), loc=(0.48, 0.18, 0.478), center_xy=True, ground_z=True)
    parts.extend(frame_m)

    # KayKit reference book stack at rear center-right (`x = +0.14, y = +0.22, z = 0.48`)
    books_m, books_img = import_cc0_meshes("kaykit/book_set.glb")
    remap_kaykit_uv_to_pbr(books_m, books_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(books_m, scale=0.38, rot=(0, 0, 0.12), loc=(0.14, 0.23, 0.478), center_xy=True, ground_z=True)
    parts.extend(books_m)

    plant_m, _ = import_cc0_meshes("kenney/plantSmall1.glb")
    remap_kenney_materials(plant_m, pal, {"wood": pal["porcelain"], "plant": pal["foliage_mid"]})
    transform_meshes(plant_m, scale=1.35, loc=(0.66, -0.14, 0.478), center_xy=True, ground_z=True)
    parts.extend(plant_m)

    ens = join_objects(parts, "ResearchDeskEnsemble")
    bake_vertex_ao(ens, strength=0.27, max_dist=0.45)
    export_glb("research_desk.glb")


def build_script_desk():
    """
    Step 2 CC0 Dual-Monitor Scriptwriting & Storyboard Ensemble (`script_desk.glb`):
    - CC0 Kenney `desk.glb` (`1.80m x 0.84m x 0.48m` at `[-0.25, 0, 0.15]`)
    - Dual angled CC0 Kenney `computerScreen.glb` Studio Displays (with real stands & obsidian glass)
    - Tactile low-profile mechanical keyboard + CC0 Kenney `chairDesk.glb`
    - Rear storyboard gallery frames built from CC0 KayKit `pictureframe_large_B.glb` & `A.glb`
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    # 1. Kenney Desk at x = -0.25, y = -0.15 (-> Three.js `[-0.25, 0, 0.15]`)
    desk_m, _ = import_cc0_meshes("kenney/desk.glb")
    remap_kenney_materials(desk_m, pal, {"wood": pal["pale_ash"], "metal": pal["titanium"]})
    transform_meshes(desk_m, scale=(2.46, 2.14, 1.25), loc=(-0.25, -0.15, 0.0), center_xy=True, ground_z=True)
    parts.extend(desk_m)

    # 2. Dual Kenney Widescreen Monitors on tabletop z = 0.478 (`metal` = LCD screen face!)
    for sx, yaw in ((-0.61, 0.14), (0.13, -0.14)):
        scr_m, _ = import_cc0_meshes("kenney/computerScreen.glb")
        remap_kenney_materials(scr_m, pal, {"metal": pal["smoked_glass"], "metalDark": pal["titanium"]})
        transform_meshes(scr_m, scale=(1.55, 1.35, 1.48), rot=(0, 0, yaw), loc=(sx, 0.04, 0.478), center_xy=True, ground_z=True)
        parts.extend(scr_m)

    # 3. Sculpted mechanical keyboard & mouse pad on tabletop z = 0.478
    parts.extend(
        [
            add_box("DeskMat", (0.86, 0.34, 0.010), loc=(-0.23, -0.26, 0.483), mat=pal["graphite"], bevel=0.004),
            add_box("MechKeyboard", (0.48, 0.17, 0.024), loc=(-0.28, -0.26, 0.495), mat=pal["alabaster"], bevel=0.006),
            add_box("Keycaps", (0.44, 0.13, 0.010), loc=(-0.28, -0.26, 0.508), mat=pal["dove_slate"], bevel=0.003),
            add_sphere("StudioMouse", 0.042, loc=(0.08, -0.26, 0.494), scale=(0.75, 1.15, 0.45), segs=14, rings=8, mat=pal["alabaster"]),
        ]
    )

    # 4. Kenney Ergonomic Chair tucked beside worker (`worker` is at x = -0.25, y = -0.85)
    chair_m, _ = import_cc0_meshes("kenney/chairDesk.glb")
    remap_kenney_materials(chair_m, pal, {"carpet": pal["upholstery"], "metalMedium": pal["titanium"]})
    transform_meshes(chair_m, scale=1.18, rot=(0, 0, math.pi + 0.45), loc=(-0.86, -0.54, 0.0), center_xy=True, ground_z=True)
    parts.extend(chair_m)

    # 5. Rear Storyboard Gallery Frames (`y = +0.88` -> Three.js `z = -0.88`, `z = 0.90` height)
    fb_m, fb_img = import_cc0_meshes("kaykit/pictureframe_large_B.glb")
    remap_kaykit_uv_to_pbr(fb_m, fb_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(fb_m, scale=(0.68, 0.45, 0.72), loc=(-0.38, 0.88, 0.52), center_xy=True, ground_z=True)
    parts.extend(fb_m)

    fa_m, fa_img = import_cc0_meshes("kaykit/pictureframe_large_A.glb")
    remap_kaykit_uv_to_pbr(fa_m, fa_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(fa_m, scale=(0.68, 0.45, 0.72), loc=(0.74, 0.88, 0.52), center_xy=True, ground_z=True)
    parts.extend(fa_m)

    ens = join_objects(parts, "ScriptDeskEnsemble")
    bake_vertex_ao(ens, strength=0.27, max_dist=0.46)
    export_glb("script_desk.glb")


def build_craft_bench():
    """
    Step 3 CC0 Artisan Papercut Workbench, Craftsman Stool & Tool Chest (`craft_bench.glb`):
    - CC0 KayKit `table_medium_long.glb` at `[-0.68, -0.15, 0]` (`1.68m x 0.90m x 0.48m`)
    - CC0 KayKit `chair_stool.glb` tucked neatly at `[-1.26, -0.52, 0]`
    - CC0 KayKit `cabinet_small_decorated.glb` papercut supply cabinet at `[-1.32, +0.80, 0]`
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    tbl_m, tbl_img = import_cc0_meshes("kaykit/table_medium_long.glb")
    remap_kaykit_uv_to_pbr(tbl_m, tbl_img, lambda _o, _p, _r, _g, _b, _h, _s, val: pal["pale_ash"] if val > 0.55 else pal["alabaster"])
    transform_meshes(tbl_m, scale=(0.56, 0.45, 0.48), loc=(-0.68, -0.15, 0.0), center_xy=True, ground_z=True)
    parts.extend(tbl_m)

    stool_m, stool_img = import_cc0_meshes("kaykit/chair_stool.glb")
    remap_kaykit_uv_to_pbr(
        stool_m,
        stool_img,
        lambda _o, poly, _r, _g, _b, _h, _s, _v: pal["cushion_teal"] if poly.center.z > 0.36 else pal["titanium"],
    )
    transform_meshes(stool_m, scale=(0.50, 0.50, 0.78), loc=(-1.28, -0.54, 0.0), center_xy=True, ground_z=True)
    parts.extend(stool_m)

    cab_m, cab_img = import_cc0_meshes("kaykit/cabinet_small_decorated.glb")
    remap_kaykit_uv_to_pbr(cab_m, cab_img, lambda o, p, r, g, b, h, s, v: _classify_kaykit_furniture(pal, o, p, r, g, b, h, s, v))
    transform_meshes(cab_m, scale=(0.76, 0.56, 0.68), rot=(0, 0, -0.24), loc=(-1.28, 0.78, 0.0), center_xy=True, ground_z=True)
    parts.extend(cab_m)

    ens = join_objects(parts, "CraftBenchEnsemble")
    bake_vertex_ao(ens, strength=0.27, max_dist=0.46)
    export_glb("craft_bench.glb")


def build_audio_booth():
    """
    Step 4 Architectural Acoustic Vocal Booth (`audio_booth.glb`, centered at `[0, +0.15, 0]`):
    - Satin Alabaster acoustic outer frame + Anodized Graphite & Nordic Ash vertical acoustic slats
    - Brushed Titanium side window mullions (leaving crisp side apertures for water-white optical quartz glass)
    - Inside CC0 KayKit `table_small.glb` script/preamp shelf & CC0 KayKit `chair_stool.glb` studio stool
    """
    reset_scene()
    pal = studio_palette()
    m_shell = pal["alabaster"]
    m_dark = pal["graphite"]
    m_ash = pal["pale_ash"]
    m_titanium = pal["titanium"]

    parts = [
        # Acoustic booth plinth & rear wall
        add_box("BoothFloor", (1.72, 1.44, 0.05), loc=(0, 0, 0.025), mat=m_dark, bevel=0.012),
        add_box("RearWall", (1.72, 0.11, 1.44), loc=(0, 0.67, 0.74), mat=m_dark, bevel=0.016),
        # Nordic-Ash vertical acoustic diffuser slats across rear interior
        *[
            add_box(f"AcousticSlat_{i}", (0.055, 0.028, 1.24), loc=(-0.64 + i * 0.16, 0.605, 0.74), mat=m_ash, bevel=0.006)
            for i in range(9)
        ],
        # Corner mullions & titanium side window frames (open side glass bays x = ±0.80)
        add_box("PostBL", (0.11, 0.11, 1.44), loc=(-0.805, 0.67, 0.74), mat=m_shell, bevel=0.014),
        add_box("PostBR", (0.11, 0.11, 1.44), loc=(0.805, 0.67, 0.74), mat=m_shell, bevel=0.014),
        add_box("PostFL", (0.10, 0.10, 1.44), loc=(-0.805, -0.67, 0.74), mat=m_shell, bevel=0.014),
        add_box("PostFR", (0.10, 0.10, 1.44), loc=(0.805, -0.67, 0.74), mat=m_shell, bevel=0.014),
        add_box("SillL", (0.08, 1.26, 0.12), loc=(-0.805, 0.0, 0.10), mat=m_titanium, bevel=0.008),
        add_box("SillR", (0.08, 1.26, 0.12), loc=(0.805, 0.0, 0.10), mat=m_titanium, bevel=0.008),
        # Roof canopy & titanium fascia
        add_box("RoofDeck", (1.78, 1.52, 0.085), loc=(0, 0.0, 1.47), mat=m_shell, bevel=0.018),
        add_box("RoofTrim", (1.80, 1.54, 0.028), loc=(0, 0.0, 1.52), mat=m_titanium, bevel=0.006),
    ]

    # Inside CC0 KayKit small preamp/script side table & studio stool
    tbl_m, tbl_img = import_cc0_meshes("kaykit/table_small.glb")
    remap_kaykit_uv_to_pbr(tbl_m, tbl_img, lambda _o, _p, _r, _g, _b, _h, _s, _v: m_ash)
    transform_meshes(tbl_m, scale=(0.42, 0.36, 0.48), loc=(-0.46, 0.20, 0.05), center_xy=True, ground_z=True)
    parts.extend(tbl_m)

    stool_m, stool_img = import_cc0_meshes("kaykit/chair_stool.glb")
    remap_kaykit_uv_to_pbr(
        stool_m,
        stool_img,
        lambda _o, poly, _r, _g, _b, _h, _s, _v: pal["upholstery"] if poly.center.z > 0.36 else m_titanium,
    )
    transform_meshes(stool_m, scale=(0.44, 0.44, 0.74), loc=(0.46, 0.18, 0.05), center_xy=True, ground_z=True)
    parts.extend(stool_m)

    booth = join_objects(parts, "AudioBooth")
    bake_vertex_ao(booth, strength=0.28, max_dist=0.50)
    export_glb("audio_booth.glb")


def build_srt_console():
    """
    Step 5 CC0 Widescreen Subtitle & Waveform Mastering Console (`srt_console.glb`):
    - CC0 Kenney `desk.glb` (`1.80m x 0.88m x 0.48m` at `[0, +0.05, 0]`)
    - CC0 Kenney `televisionModern.glb` ultrawide mastering monitor (`1.44m` wide, with real stand!)
    - CC0 Kenney `chairDesk.glb` ergonomic swivel chair angled at `[-0.58, -0.34, 0]`
    - Precision brushed-titanium jog-shuttle & fader control surface
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    desk_m, _ = import_cc0_meshes("kenney/desk.glb")
    remap_kenney_materials(desk_m, pal, {"wood": pal["pale_ash"], "metal": pal["titanium"]})
    transform_meshes(desk_m, scale=(2.46, 2.24, 1.25), loc=(0.0, 0.05, 0.0), center_xy=True, ground_z=True)
    parts.extend(desk_m)

    # Kenney `televisionModern.glb` (`metal` = front obsidian LCD glass at `y ≈ +0.30` -> Three.js `z ≈ -0.30`)
    tv_m, _ = import_cc0_meshes("kenney/televisionModern.glb")
    remap_kenney_materials(tv_m, pal, {"metal": pal["smoked_glass"], "metalDark": pal["titanium"]})
    transform_meshes(tv_m, scale=(2.12, 1.45, 1.44), loc=(0.0, 0.34, 0.478), center_xy=True, ground_z=True)
    parts.extend(tv_m)

    # Tactile mastering deck & jog wheel on desktop
    parts.extend(
        [
            add_box("MasteringDeck", (0.82, 0.24, 0.028), loc=(-0.10, -0.14, 0.492), mat=pal["graphite"], bevel=0.008),
            add_cyl("JogWheel", 0.078, 0.034, loc=(0.46, -0.14, 0.498), verts=20, mat=pal["titanium"], bevel=0.006),
            add_cyl("JogCap", 0.048, 0.040, loc=(0.46, -0.14, 0.504), verts=16, mat=pal["obsidian"]),
        ]
    )

    chair_m, _ = import_cc0_meshes("kenney/chairDesk.glb")
    remap_kenney_materials(chair_m, pal, {"carpet": pal["upholstery"], "metalMedium": pal["titanium"]})
    transform_meshes(chair_m, scale=1.18, rot=(0, 0, math.pi + 0.42), loc=(-0.60, -0.34, 0.0), center_xy=True, ground_z=True)
    parts.extend(chair_m)

    ens = join_objects(parts, "SrtConsoleEnsemble")
    bake_vertex_ao(ens, strength=0.27, max_dist=0.46)
    export_glb("srt_console.glb")


def build_vault_nas_scanner():
    """
    Step 7 CC0 Optical Inspection Gantry & 4-Bay Enterprise Vault NAS (`vault_nas_scanner.glb`):
    - Left (`x = -0.58, y = -0.05`): Dual CC0 KayKit `structure_low.glb` lattice columns + Alabaster/Titanium bridge
    - Right (`x = +0.62, y = +0.05`): CC0 Kenney `bookcaseClosedDoors.glb` rack shell + 4 stacked
      CC0 KayKit `containers_A.glb` hot-swap storage array bays at `z = 0.28, 0.54, 0.80, 1.06`
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    # 1. Optical Scanner Gantry at x = -0.58, y = -0.05 (open throat width 0.68m, height 1.04m)
    for px in (-0.98, -0.18):
        st_m, st_img = import_cc0_meshes("kaykit/structure_low.glb")
        remap_kaykit_uv_to_pbr(
            st_m,
            st_img,
            lambda _o, _p, _r, _g, _b, _h, _s, val: pal["titanium"] if val > 0.32 else pal["graphite"],
        )
        transform_meshes(st_m, scale=(0.11, 0.32, 1.08), loc=(px, -0.05, 0.0), center_xy=True, ground_z=True)
        parts.extend(st_m)

    parts.extend(
        [
            add_box("ScannerHeader", (1.02, 0.60, 0.14), loc=(-0.58, -0.05, 1.12), mat=pal["alabaster"], bevel=0.020),
            add_box("ScannerCrown", (1.04, 0.62, 0.036), loc=(-0.58, -0.05, 1.20), mat=pal["titanium"], bevel=0.008),
            add_box("ScannerPlinthL", (0.22, 0.60, 0.05), loc=(-0.98, -0.05, 0.025), mat=pal["graphite"], bevel=0.010),
            add_box("ScannerPlinthR", (0.22, 0.60, 0.05), loc=(-0.18, -0.05, 0.025), mat=pal["graphite"], bevel=0.010),
        ]
    )

    # 2. 4-Bay Enterprise Vault NAS Rack at x = +0.62, y = +0.05 (-> Three.js `[0.62, 0, -0.05]`)
    parts.extend(
        [
            add_box("NasPlinth", (0.96, 0.84, 0.08), loc=(0.62, 0.05, 0.04), mat=pal["graphite"], bevel=0.018),
            add_box("NasOuterShell", (0.92, 0.78, 1.28), loc=(0.62, 0.08, 0.70), mat=pal["alabaster"], bevel=0.028, segs=3),
            add_box("NasFrontRecess", (0.78, 0.08, 1.14), loc=(0.62, -0.29, 0.68), mat=pal["obsidian"], bevel=0.012),
            add_box("NasTopTrim", (0.94, 0.80, 0.036), loc=(0.62, 0.08, 1.35), mat=pal["titanium"], bevel=0.008),
        ]
    )

    for bay_z in (0.20, 0.46, 0.72, 0.98):
        bay_m, bay_img = import_cc0_meshes("kaykit/containers_A.glb")
        remap_kaykit_uv_to_pbr(
            bay_m,
            bay_img,
            lambda _o, _p, _r, _g, _b, _h, sat, _v: pal["dove_slate"] if sat > 0.20 else pal["titanium"],
        )
        # Spans z = bay_z .. bay_z + 0.17 (centers at 0.285, 0.545, 0.805, 1.065), front face at y ≈ -0.35 (`z_three ≈ +0.35`)
        transform_meshes(bay_m, scale=(1.42, 0.42, 0.86), loc=(0.62, -0.25, bay_z), center_xy=True, ground_z=True)
        parts.extend(bay_m)

    ens = join_objects(parts, "VaultNasScannerEnsemble")
    bake_vertex_ao(ens, strength=0.28, max_dist=0.50)
    export_glb("vault_nas_scanner.glb")


def build_workshop_planter():
    """
    CC0 Studio Botanical Planter (`workshop_planter.glb`):
    Replaces raw terracotta cylinders & dodecahedron blobs in `WorkshopBase.tsx` with
    CC0 Kenney `tree_small.glb` + `pottedPlant.glb` + KayKit `bush.glb` in a Satin Stone planter.
    """
    reset_scene()
    pal = studio_palette()

    parts = [
        add_box("PlanterBase", (0.68, 0.68, 0.055), loc=(0, 0, 0.028), mat=pal["graphite"], bevel=0.016),
        add_box("PlanterBody", (0.62, 0.62, 0.26), loc=(0, 0, 0.18), mat=pal["alabaster"], bevel=0.026, segs=3),
        add_box("PlanterRim", (0.66, 0.66, 0.036), loc=(0, 0, 0.32), mat=pal["pale_ash"], bevel=0.012),
        add_box("PlanterSoil", (0.54, 0.54, 0.030), loc=(0, 0, 0.325), mat=pal["soil"], bevel=0.006),
    ]

    t1_m, _ = import_cc0_meshes("kenney/tree_small.glb")
    remap_kenney_materials(t1_m, pal, {"leafsGreen": pal["foliage_mid"], "woodBark": pal["bark"]})
    transform_meshes(t1_m, scale=(1.32, 1.32, 0.98), rot=(0, 0, 0.3), loc=(-0.06, -0.02, 0.32), center_xy=True, ground_z=True)
    parts.extend(t1_m)

    p2_m, _ = import_cc0_meshes("kenney/pottedPlant.glb")
    remap_kenney_materials(p2_m, pal, {"plant": pal["foliage_light"], "wood": pal["soil"], "woodDark": pal["soil"]})
    transform_meshes(p2_m, scale=0.92, rot=(0, 0, 1.4), loc=(0.14, 0.10, 0.22), center_xy=True, ground_z=True)
    parts.extend(p2_m)

    for bx, by, sc, rz in ((-0.16, 0.14, 0.64, 0.4), (0.15, -0.14, 0.58, 1.7)):
        bush_m, bush_img = import_cc0_meshes("kaykit/bush.glb")
        remap_kaykit_uv_to_pbr(bush_m, bush_img, lambda _o, _p, r, g, _b, _h, _s, _v: pal["foliage_deep"] if g >= r else pal["soil"])
        transform_meshes(bush_m, scale=sc, rot=(0, 0, rz), loc=(bx, by, 0.325), center_xy=True, ground_z=True)
        parts.extend(bush_m)

    planter = join_objects(parts, "WorkshopPlanter")
    bake_vertex_ao(planter, strength=0.28, max_dist=0.45)
    export_glb("workshop_planter.glb")


def build_compliance_gate():
    """
    CC0 Architectural Compliance Inspection Portal (`compliance_gate.glb`):
    Replaces the 3 plain `<boxGeometry>` pillars/header at `COMPLIANCE_GATE_POS` with
    dual CC0 KayKit `structure_tall.glb` precision lattice towers + Satin Alabaster & Graphite
    sensor bridge + Brushed Titanium perch rod (`[0, -0.16, 2.48]` -> Three.js `[0, 2.48, 0.16]`)
    for `LedgerOwlGuardian`.
    """
    reset_scene()
    pal = studio_palette()
    parts = []

    for px in (-0.78, 0.78):
        st_m, st_img = import_cc0_meshes("kaykit/structure_tall.glb")
        remap_kaykit_uv_to_pbr(
            st_m,
            st_img,
            lambda _o, _p, _r, _g, _b, _h, _s, val: pal["titanium"] if val > 0.32 else pal["graphite"],
        )
        transform_meshes(st_m, scale=(0.17, 0.40, 0.90), loc=(px, 0.0, 0.04), center_xy=True, ground_z=True)
        parts.extend(st_m)
        parts.append(add_box(f"GateFoot_{px}", (0.36, 0.78, 0.06), loc=(px, 0.0, 0.03), mat=pal["graphite"], bevel=0.012))

    parts.extend(
        [
            add_box("GateBridge", (1.96, 0.82, 0.26), loc=(0, 0.0, 1.92), mat=pal["alabaster"], bevel=0.026, segs=3),
            add_box("GateBridgeTrim", (2.00, 0.86, 0.045), loc=(0, 0.0, 2.06), mat=pal["titanium"], bevel=0.010),
            add_box("SignBacking", (1.68, 0.08, 0.42), loc=(0, -0.18, 2.24), mat=pal["graphite"], bevel=0.012),
            # Owl perch supports & horizontal titanium perch rod at Three.js `[0, 2.48, 0.16]` (Blender `y = -0.16, z = 2.48`)
            add_cyl("PerchPostL", 0.016, 0.12, loc=(-0.22, -0.16, 2.42), verts=12, mat=pal["titanium"]),
            add_cyl("PerchPostR", 0.016, 0.12, loc=(0.22, -0.16, 2.42), verts=12, mat=pal["titanium"]),
            add_cyl("OwlPerchRod", 0.026, 0.58, loc=(0, -0.16, 2.48), rot=(0, math.radians(90), 0), verts=16, mat=pal["titanium"], bevel=0.004),
        ]
    )

    gate = join_objects(parts, "ComplianceGate")
    bake_vertex_ao(gate, strength=0.27, max_dist=0.54)
    export_glb("compliance_gate.glb")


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
    build_research_desk()
    build_script_desk()
    build_craft_bench()
    build_audio_booth()
    build_srt_console()
    build_vault_nas_scanner()
    build_workshop_planter()
    build_compliance_gate()
    print("ALL_17_HARMONIZED_CC0_FACTORY_GLB_READY")
