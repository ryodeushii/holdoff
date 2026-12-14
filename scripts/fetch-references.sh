#!/usr/bin/env bash
set -euo pipefail

mkdir -p references
cd references

fetch() {
    local file=$1 digest=$2 path=$3
    if [[ ! -f $file ]]; then
        curl --fail --location --proto '=https' --retry 2 --remove-on-error \
            "https://www.hantek.com/$path" -o "$file"
    fi
    printf '%s  %s\n' "$digest" "$file" | sha256sum --check
}

fetch driver.zip 805131488bf8b71fef3d736750613eaefdd0735cb5298ca3e0e2f06cce6d20d5 uploadpic/hantek/files/20251125/Hantek6000B.zip
fetch manual.pdf 777654e7315377303b9383283bc8f08bbdc672039e9ba614f7907c43069e44fe Product/Hantek6000BX/HT6004BX_Manual.pdf
fetch sdk.zip 882225b1e00f667bdb1b745284e19ac5d98ce3026e7717c3750868f516a0fb4b Product/Hantek6000BX/HT6004BX_SDK.zip
fetch software.rar 4219ef89b6532abfd538f8de26dd45eb8ecb6f967b2b511a8d3a068260b75a3e uploadpic/hantek/files/20220517/Hantek-6000_Ver2.2.7_D20220325.rar

unzip -qn driver.zip -d driver
unzip -qn sdk.zip -d sdk
7z x -aos -osoftware software.rar

rev=bc11c4902b81b7f04facdbda8eeb0443237ee4c8
if [[ ! -d hantek6xx4-lib ]]; then
    git clone --no-checkout https://github.com/DKrepsky/hantek6xx4-lib.git
    git -C hantek6xx4-lib switch --detach "$rev"
fi
if [[ $(git -C hantek6xx4-lib rev-parse HEAD) != "$rev" ]]; then
    echo "Expected hantek6xx4-lib at $rev. Leaving existing checkout unchanged." >&2
    exit 1
fi
