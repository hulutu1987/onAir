// Reproducible device exports of the original square AI artwork.
import {createRequire} from 'node:module'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const sharp=createRequire(new URL('../Service/package.json',import.meta.url))('sharp')
process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const ios='iOS/Resources/Assets.xcassets/', android='Android/app/src/main/res/'
const art=sharp('Artwork/onAir-eagle.png',{failOn:'error'})
const {width,height,hasAlpha}=await art.metadata()
if(width!==height || width<1024 || hasAlpha)throw Error('Expected an opaque, square icon at full resolution')
const png=size=>art.clone().resize(size,size).png({compressionLevel:9}).toBuffer()
const mark=await png(192)
await writeFile(ios+'AppIcon.appiconset/icon.png',await png(1024))
await writeFile(ios+'mark.imageset/mark.png',mark)
await writeFile(android+'drawable-nodpi/mark.png',mark)
await writeFile(android+'drawable-nodpi/icon.png',await png(512))
await mkdir(android+'mipmap-anydpi-v26',{recursive:true})
// Adaptive icons expose the central 72dp of a 108dp viewport. Keep the
// wing tips and the newspaper clear of the round and squircle masks.
await writeFile(android+'mipmap-anydpi-v26/ic_launcher.xml',`<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/onair_background"/>
    <foreground>
        <inset android:inset="17%">
            <bitmap android:src="@drawable/icon" android:gravity="fill"/>
        </inset>
    </foreground>
</adaptive-icon>
`)
await writeFile('Service/share/eagle.jpg',await art.clone().resize(600).jpeg({quality:91,mozjpeg:true}).toBuffer())
await writeFile(android+'values/onair_brand.xml','<resources><color name="onair_background">#FD1E01</color></resources>\n')
