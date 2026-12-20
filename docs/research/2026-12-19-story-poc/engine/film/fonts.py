"""fonts.py <node_modules> <out>: fframes wants one file per weight, the page has one file for all."""
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


def save(source, family, weight, file, joined=True):
    font = instantiateVariableFont(TTFont(f"{sys.argv[1]}/@fontsource-variable/{source}/files/{source}-latin-wght-normal.woff2"), {"wght": weight})
    font.flavor = None
    font["OS/2"].usWeightClass = weight
    for name in (16, 17, 25):
        font["name"].removeNames(nameID=name)
    font["name"].setName(family, 1, 3, 1, 0x409)
    if not joined:  # browsers don't join "ff" in spaced text, fframes does
        for feature in font["GSUB"].table.FeatureList.FeatureRecord:
            if feature.FeatureTag in ("liga", "clig"):
                feature.Feature.LookupListIndex, feature.Feature.LookupCount = [], 0
    font.save(f"{sys.argv[2]}/{file}.ttf")


for weight in (450, 500, 550, 650, 700):
    save("geist", "Geist", weight, f"geist-{weight}")
save("geist-mono", "Geist Mono", 450, "geist-mono-450")
save("geist", "Geist Caption", 500, "geist-caption", joined=False)
