#!/usr/bin/env bash
# Optimizes raw-assets/ -> public/assets/ for Quest Browser:
# meshopt geometry compression, WebP textures (max 1024 px, 512 for foliage),
# simplification only for heavy static props. Animated / interactive parts
# (car wheels, doors, steering, pedals; hand and human bones) are never joined
# or flattened. KTX2 is not used yet: toktx/basisu are not installed here (see
# docs/DECISIONS.md).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=public/assets
mkdir -p $OUT/models $OUT/tex $OUT/hdri
GT="npx --no-install gltf-transform"

opt_static() { # id ratio [texsize]
  local src=raw-assets/ph/$1/$1_1k.gltf
  $GT optimize "$src" "$OUT/models/$1.glb" --compress meshopt --texture-compress webp --texture-size "${3:-1024}" \
    --simplify true --simplify-ratio "$2" --simplify-error "${4:-0.004}" --instance false --palette false >/dev/null
  echo "$1 $(stat -c %s $OUT/models/$1.glb)"
}
opt_keep() { # src out
  $GT optimize "$1" "$OUT/models/$2.glb" --compress meshopt --texture-compress webp --texture-size 1024 \
    --simplify false --join false --flatten false --instance false --palette false >/dev/null
  echo "$2 $(stat -c %s $OUT/models/$2.glb)"
}
opt_static street_lamp_01 0.03 512 0.03
opt_static modular_urban_apartments_facade 0.2 1024 0.004
opt_static water_manhole_cover 0.02 512 0.02
opt_static fire_hydrant 0.03 512 0.02
opt_static utility_box_01 0.25 512 0.01
opt_static painted_wooden_bench 1
opt_static covered_car 0.6

# car: keep hierarchy (doors/wheels/steering pivots), no simplify, no join
opt_keep raw-assets/car/CarConcept.glb car_concept
# traffic LOD: one joined mesh per material, ~12% triangles (wheels not animated)
$GT optimize raw-assets/car/CarConcept.glb $OUT/models/car_lod.glb --compress meshopt --texture-compress webp --texture-size 512 --simplify true --simplify-ratio 0.02 --simplify-error 0.02 --instance false --palette false >/dev/null; echo "car_lod $(stat -c %s $OUT/models/car_lod.glb)"
# people: skinned + animated
$GT optimize raw-assets/people/Soldier.glb $OUT/models/person_soldier.glb --compress meshopt --texture-compress webp --texture-size 1024 --simplify true --simplify-ratio 0.6 --simplify-error 0.002 --join false --flatten false --instance false --palette false >/dev/null; echo soldier
$GT optimize raw-assets/people/Michelle.glb $OUT/models/person_michelle.glb --compress meshopt --texture-compress webp --texture-size 1024 --simplify true --simplify-ratio 0.3 --simplify-error 0.002 --join false --flatten false --instance false --palette false >/dev/null; echo michelle
# hands: skinned, untouched geometry
for s in left right; do cp raw-assets/hands/$s.glb $OUT/models/hand_$s.glb; done

node tools/textures.mjs
cp raw-assets/hdri/*.hdr $OUT/hdri/
cp raw-assets/credits.json $OUT/credits.json
du -sh $OUT
