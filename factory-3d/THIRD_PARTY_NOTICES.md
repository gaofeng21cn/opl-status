# Third-Party Open-Source 3D Assets (`factory-3d`)

The AutoCast 3D miniature diorama (`factory-3d`) incorporates and palette-harmonizes
public-domain **CC0 1.0 Universal** 3D models from the following open-source asset packs.
All bundled source meshes under `factory-3d/assets-src/cc0/` and derived `.glb` bundles
under `factory-3d/public/models/` are compatible with `opl-status`'s `Apache-2.0` license.

## 1. KayKit 3D Asset Packs — Kay Lousberg (`CC0-1.0`)

- **Author**: Kay Lousberg (KayKit)
- **License**: Creative Commons Zero v1.0 Universal (`CC0-1.0`, Public Domain Dedication)
- **Upstream Packs Used**:
  - `KayKit-Furniture-Bits-1.0`: `shelf_B_large_decorated`, `book_set`, `cabinet_small_decorated`,
    `table_medium_long`, `table_small`, `chair_stool`, `lamp_table`, `pictureframe_large_A`,
    `pictureframe_large_B`, `pictureframe_standing_A`, `cactus_medium_A`
  - `KayKit-Space-Base-Bits-1.0`: `containers_A`, `containers_B`, `structure_low`, `structure_tall`
  - `KayKit-City-Builder-Bits-1.0`: `bush`
- **Harmonization**: Re-materialized in `factory-3d/scripts/generate_glb_assets.py` into
  the unified Nordic White-Ash, Satin Alabaster, Anodized Graphite, and Brushed Titanium
  Craft-Broadcast Studio PBR material system with baked raycast Vertex-Color AO (`COLOR_0`).

## 2. Kenney 3D Asset Kits — Kenney Vleugels (`CC0-1.0`)

- **Author**: Kenney (Kenney Vleugels)
- **License**: Creative Commons Zero v1.0 Universal (`CC0-1.0`, Public Domain Dedication)
- **Upstream Kits Used**:
  - `Kenney Furniture Kit`: `desk`, `computerScreen`, `chairDesk`, `bookcaseClosedDoors`,
    `bookcaseClosedWide`, `televisionModern`, `pottedPlant`, `plantSmall1`
  - `Kenney Nature Kit`: `tree_small`
- **Harmonization**: Assembled and re-materialized in `factory-3d/scripts/generate_glb_assets.py`
  for `research_desk.glb`, `script_desk.glb`, `srt_console.glb`, `vault_nas_scanner.glb`,
  and `workshop_planter.glb`.
