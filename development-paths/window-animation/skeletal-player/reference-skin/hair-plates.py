"""Separate visible ink from its underpaint in Apricot's registered 570 × 475 portrait."""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import (binary_dilation, binary_fill_holes, distance_transform_edt, label,
                           gaussian_filter)

folder = Path(__file__).resolve().parent
read = lambda name: np.asarray(Image.open(folder / (name + ".png")).convert("RGBA"), dtype=float)
image = read("neutral")[..., :3]
height, width = image.shape[:2]
y, x = np.mgrid[:height, :width]
alpha = lambda name: read(name)[..., 3] / 255
front = np.maximum.reduce([alpha(name) for name in ("frontHair", "copperFringe", "starClip")])
registered_front = front.copy()
rear = alpha("backHair")
skin = alpha("face")
hands = np.maximum(alpha("fingersLeft"), alpha("fingersRight"))
clothes = alpha("body")
r, g, b = image.transpose(2, 0, 1)


def extend(rgb, valid, soften=0):
    """Closest observed colour, optionally regularized only in the unknown region."""
    sy, sx = distance_transform_edt(~valid, return_distances=False, return_indices=True)
    filled = rgb[sy, sx]
    if soften:
        smoothed = gaussian_filter(filled, (soften, soften, 0), mode="nearest")
        filled = np.where(valid[..., None], rgb, smoothed)
    return filled


def save(name, rgb, opacity):
    out = np.dstack((rgb, opacity * 255)).round().clip(0, 255).astype("uint8")
    out[out[..., 3] == 0, :3] = 0
    Image.fromarray(out).save(folder / ("hair-" + name + ".png"), optimize=True)


def mix(over, under, a):
    return under + a[..., None] * (over - under)


def required_alpha(observed, background):
    diff = observed-background
    per_channel = np.where(diff<0,-diff/np.maximum(1,background),diff/np.maximum(1,255-background))
    return np.clip(np.max(per_channel,axis=2),0,1)


def remove_underpaint(observed, under, opacity):
    """Recover source ink, retaining fractional coverage at the antialiased edge."""
    a = np.maximum(opacity[..., None], 1 / 255)
    return np.clip((observed - (1-a) * under) / a, 0, 255)


# The grown top is always beneath the opaque hair cap. Its smooth outline gives
# the face inspector and the newly exposed forehead a continuous skin surface.
scalp = 1 - ((x-285)/125)**2 - ((y-236)/137)**2
upper = np.clip((scalp*50+.5), 0, 1)
transition = np.clip((y-285)/26,0,1)
face = (1-transition)*upper+transition*skin
for ear_x in [181,391]:
    ear_shape = np.clip((1-((x-ear_x)/19)**2-((y-316)/26)**2)*12+.5,0,1)
    face = np.maximum(face,ear_shape)
face = np.maximum(face, binary_fill_holes(face > .5) * (face == 0) * (y < 323))
face = np.clip(face, 0, 1)

# Registration can put a subpixel row of dark fringe in *both* source plates.
# Refine only hair-to-skin junctions. On either side of the feathered boundary,
# match the actual illustrated RGB to neighbouring clean skin and dark lock ink.
face_interface = (face > .92) & (y > 148) & (y < 331)
light_skin = (r > 173) & (g > 117) & (b > 81) & (r-g < 117)
near = distance_transform_edt(front < .5) < 4
inside = distance_transform_edt(front >= .5) < 4
band = face_interface & near & inside
hair_seed = (front > .68) & ((g < 102) | ((r-g > 91) & (b < 88)))
skin_seed = (face > .94) & (front < .25) & light_skin
strand_color = extend(image, hair_seed)
skin_color = extend(image, skin_seed, 1.7)
delta = strand_color - skin_color
coverage = np.sum((image-skin_color)*delta, axis=2) / np.maximum(1, np.sum(delta**2, axis=2))
coverage = np.clip((coverage-.018)/.964, 0, 1)
# At eye corners and brows dark skin strokes reach underneath the hairline.
# Use the registered strand silhouette there so the lash never lifts with a lock.
lash = np.maximum(alpha("lashLeft"), alpha("lashRight"))
brow = ((x<249) & (x>179) & (abs(y-(198+.0053*(x-224)**2))<4.3)) | (
       (x>321) & (x<396) & (abs(y-(198+.0043*(x-346)**2))<4.5))
contact_ink = (lash > .1) | brow
front = np.where(band & ~contact_ink, coverage, front)
# A few registered pixels sit just outside the front mask at the sharp copper tip.
# Orange is distinctive here even against the dark printed outline.
copper = (x>257)&(x<320)&(y>232)&(y<263)&(r>110)&(r-g>80)&(g-b>27)
front = np.where(copper, np.maximum(front, coverage), front)
front = np.rint(front*255)/255
face = np.rint(face*255)/255

# Underpaint skin from *unoccluded* face colour. Exclude eye/brow/mouth ink and
# freckles as fill donors, then put the original visible features back intact.
clean_skin = (face>.98)&(front<.03)&(r>225)&(g>157)&(b>122)&(r-g<92)
eye_band = (y>234)&(y<309)&(((x>168)&(x<262))|((x>311)&(x<405)))
clean_skin &= ~eye_band & ~brow & (abs(y-342)>3) & (distance_transform_edt(front<.04)>2)
# Only exposed midface supplies the distant complexion. At an actual edge
# continue the adjacent observed gradient over a short band before fading it.
complexion = np.median(image[(x>=268)&(x<305)&(y>=274)&(y<293)],axis=0)
lateral = np.clip(abs(x-285)/132,0,1)**2
base_skin = complexion - lateral[...,None]*np.array([4.,15.,18.])
observed_skin = extend(image,clean_skin,3)
distance = distance_transform_edt(~clean_skin)
edge_influence = np.exp(-(distance/9)**2)
skin_fill = mix(observed_skin,base_skin,edge_influence)
# The painted shadows on the forehead travel with the originating locks.
# Their exposed skin layer has low-frequency illumination from the actual cheek.
upper_cleanup = np.clip((268-y)/27,0,1)
skin_fill = mix(base_skin,skin_fill,upper_cleanup)
for cx, left, right, curvature in [(224,179,249,.0053),(346,321,397,.0043)]:
    u = np.clip((x-left)/(right-left), 0, 1)
    thickness = 2.5*np.sin(np.pi*u)**.72
    center = 201+curvature*(x-cx)**2
    strength = np.clip(thickness+.5-abs(y-center),0,1)*.82*((x>left)&(x<right))
    skin_fill = mix(np.array([63.,29.,22.]),skin_fill,strength)
# Promote dark subpixel fringe/temple outlines at the registered boundary
# onto the lock itself. Exclude the real brows and eyelash landmarks.
near_lock = distance_transform_edt(front < .1) < 4.2
optical_hair = np.sum((image-skin_fill)*(strand_color-skin_fill), axis=2) / np.maximum(
    1,np.sum((strand_color-skin_fill)**2,axis=2))
promote = face_interface & near_lock & ~contact_ink & (g<skin_fill[...,1]-4)
front = np.where(promote,np.maximum(front,np.clip(optical_hair,0,1)),front)
front = np.rint(front*255)/255
# Ignore isolated specks in the old fringe registration. The lash guard
# covers the two eye openings while preserving the real temple tips at their sides.
components, _ = label(front>.035)
large = np.bincount(components.ravel())>72
large[0] = False
front *= binary_dilation(large[components],iterations=1)
lash_guard = binary_dilation(lash>.10,iterations=3) & (
    ((x>=179)&(x<=259)) | ((x>=314)&(x<=394)))
front[lash_guard] = 0
# Preserve the eyelash tip painted across each temple edge. Only this small
# foreground detail sits in front of the lock; its rest pigment is separated
# from the lock itself so moving the hair does not duplicate or cut the lash.
wing_distance = np.minimum(x-165,410-x)
wing_width = np.clip(wing_distance,0,11)
wing_area = (((x>=165)&(x<181))|((x>395)&(x<=410))) & (
    (y+1>265.3-.48*wing_width)&(y-1<266.8+.45*wing_width))
wing_ink = np.clip((70-g)/37,0,1)*np.clip((118-r)/56,0,1)*wing_area
front_saved = front.copy()
# Row above the eyelash tells which part sits on brown hair, and which on skin.
for row in range(258,277):
    mask = wing_area[row]
    front[row,mask] = .5*(front_saved[258,mask]+front_saved[276,mask])
eye_wing = wing_ink > .03
# Flat rear paint is extended only behind parts that were hidden. The visible
# rear-hair texture still comes from the supplied image at its exact position.
visible_rear = (rear>.94)&(front<.02)&(face<.03)&(hands<.02)&(clothes<.02)
visible_rear &= (r>45)&(r<190)&(g<110)&(b<99)&(r-g>19)
rear_ink_fill = extend(image, visible_rear, 1.8)
rear_fill = mix(rear_ink_fill,np.array([86.,41.,31.]),np.exp(-(distance_transform_edt(~visible_rear)/9)**2))
under_face = (face>.35)&(y<379)
rear = np.maximum(rear, under_face.astype(float))
rear *= 1 - np.maximum(hands, clothes)*(y>377)
rear = np.rint(rear*255)/255

# Preserve all non-character pixels, the body, the window and the hands. Fill
# the concealed empty space with the black base of the window.
occupied = (rear>.001)|(front>.001)|(face>.001)
stage = np.zeros_like(image)
stage = np.where((~occupied)[...,None], image, stage)
for name in ["body","sill","fingersLeft","fingersRight"]:
    part = read(name)
    stage = mix(part[...,:3],stage,part[...,3]/255)
stage = np.where((~occupied)[...,None], image, stage).round()
# Exact observed rear/background pixels remain in place except at junctions
# where an upper material will expose this freshly completed underpaint.
rear = np.where((rear>0)&(face==0)&(front==0),np.maximum(rear,required_alpha(image,stage)),rear)
rear = np.ceil(rear*255)/255
rear_ink = np.where(((face<.002)&(front<.002))[...,None],
                    remove_underpaint(image,stage,rear),rear_fill).round()
under = mix(rear_ink,stage,rear).round()
# Continuously lower the shadow of each lock into the real face, preserving the
# authentic eyelids, lash tips, nose and mouth on their own facial material.
near_lock_distance = distance_transform_edt(front<.08)
forehead = (y<256)&(x>163)&(x<407)
temples = (y<329)&(((x<208)&(x>157))|((x>370)&(x<412)))
corridor = (forehead|temples|((x>253)&(x<325)&(y<265))) & (face>.98)&~lash_guard
band_weight = np.clip((9-near_lock_distance)/5,0,1)*corridor
# Fill the entire covered forehead, and the thin cast-shadow corridor beneath it.
# A small but real forward opacity carries the shading on its originating lock.
band_weight = np.where(front>.90,1,band_weight)
# The drawn crease of each eyelid lies on bare skin, just above the lash.
# Keep it on the face beyond the actual blunt edge of the fringe.
crease = ((y>223)&(y<243)&(((x>184)&(x<251))|((x>317)&(x<398))))
keep_line = ((brow&(g<78)&(r<131))|(crease&(g<156)&(r<218)))&(front<.17)
band_weight[keep_line] = 0
# The obscured central tip of either ear is more deeply shaded than the cheek.
# Extrapolate the visible ear colour and the short soft line dividing it from
# the cheek beneath the front lock, following the angle of the original ink.
side_x = np.minimum(x,575-x)
ear_line = 185+.46*(y-326)
ear_zone = np.clip((y-308)/9,0,1)*np.clip((341-y)/7,0,1)*np.clip((199-side_x)/10,0,1)
ear_tone = mix(np.array([203.,137.,114.]),skin_fill,np.clip((ear_line-side_x+1)/3,0,1))
ear_crease = np.clip((1.55-np.abs(side_x-ear_line))/.9,0,1)*np.clip((y-312)/12,0,1)
ear_tone = mix(np.array([96.,49.,35.]),ear_tone,ear_crease)
skin_fill = mix(ear_tone,skin_fill,ear_zone)
face = np.where((face>0)&(front==0)&(band_weight==0),np.maximum(face,required_alpha(image,under)),face)
face = np.ceil(face*255)/255
source_visible = remove_underpaint(image,under,face)
face_ink = mix(skin_fill,source_visible,band_weight)
face_ink = np.where(lash_guard[...,None],source_visible,face_ink)
face_ink = np.where(eye_wing[...,None],image,face_ink).round()
under = mix(face_ink,under,face).round()
# Assign the minimum physically required coverage to the visible edge. This
# keeps strong pigment changes on their actual moving material, with only
# 8-bit source-over rounding left in the assembled portrait.
paint_front = (front>0) | (band_weight>0)
front = np.where(paint_front,np.maximum(front,required_alpha(image,under)),0)
front = np.ceil(front*255)/255
front_ink = remove_underpaint(image,under,front)
# Solve the tiny foreground eyelash plates last. Behind them paint the nearest
# observed brown of the same lock. Tool views can now cut out each layer cleanly.
solid_hair = (front>.98)&~binary_dilation(eye_wing,iterations=4)
behind_wing = extend(image,solid_hair)
front_ink = np.where(eye_wing[...,None],behind_wing,front_ink)

save("stage",stage,np.ones_like(front))
save("rear",rear_ink,rear)
save("face",face_ink,face)
# Split the material in front of the face into two surfaces. Dark lock ink
# has its own alpha. Pale skin-coloured antialiasing and cast shading are a
# separate contact plate clipped to the painted face during playback.
# This is also what makes hair-only genuinely transparent between locks.
split = (face==1) & (y>143) & (y<344)
topology = front_saved>.33
components, _ = label(topology,structure=np.ones((3,3)))
large = np.bincount(components.ravel())>80
large[0]=False
near_core = distance_transform_edt(~large[components])<1.65
ear_lip = (y>310)&(y<343)
authored_edge = distance_transform_edt(registered_front<.30)
near_core &= ~ear_lip | (authored_edge<1.5)
interior_distance = distance_transform_edt(large[components])
split &= ((interior_distance<2.4) | (ear_lip & (authored_edge>1.4))) & (alpha("starClip")<.03)
pigment = ((g<113)&(b<102)&(r<202)) | ((r-g>93)&(b<98)&(g-b>20))
hair_interior = near_core & (front_saved>.66) & pigment & ~eye_wing & ~lash_guard
hair_color = extend(image,hair_interior)
skin_base = extend(image,clean_skin,2)
hair_delta = hair_color-skin_base
optical = np.sum((image-skin_base)*hair_delta,axis=2)/np.maximum(1,np.sum(hair_delta**2,axis=2))
optical = np.clip((optical-.11)/.84,0,1)
core = np.where(split,np.minimum(front,optical)*near_core,front)
core = np.where(split & (lash_guard|keep_line),0,core)
core = np.where(eye_wing,np.minimum(front,front_saved),core)
core = np.floor(core*255)/255
# Sample clean strand colour at mixed texels; preserve the real red highlight
# and interior brushwork of fully opaque locks at their original UV.
corrected_ink = np.where(((core==1)|~split|eye_wing)[...,None],front_ink,hair_color)
goal = mix(front_ink,under,front)
# Keep enough transmitted light for the known skin tint to be representable.
lighter = np.where(corrected_ink>0,goal/np.maximum(1,corrected_ink),1)
darker = np.where(corrected_ink<255,(255-goal)/np.maximum(1,255-corrected_ink),1)
max_core = np.clip(np.minimum(lighter,darker).min(axis=2),0,1)
core = np.where(split & (core<1),np.floor(np.minimum(core,max_core)*255)/255,core)
behind = np.clip((goal-core[...,None]*corrected_ink)/np.maximum(1/255,1-core[...,None]),0,255)
behind = np.where(((core<1)&split)[...,None],behind,under)
shade = np.ceil(required_alpha(behind,under)*255)/255
shade_ink = remove_underpaint(behind,under,shade)
actual_behind = mix(shade_ink.round(),under,shade).round()
final_under_wing = mix(corrected_ink.round(),actual_behind,core).round()
wing_alpha = np.where(eye_wing,np.maximum(wing_ink,required_alpha(image,final_under_wing)),0)
wing_alpha = np.ceil(wing_alpha*255)/255
save("lashes",remove_underpaint(image,final_under_wing,wing_alpha),wing_alpha)
save("shadow",shade_ink,shade)
save("front",corrected_ink,core)
