// Exercise the portable publisher in clean checkouts without the optional
// macOS screening executable. This only runs inside these test processes.
import {existsSync} from 'node:fs'
import {binary} from '../../safety/setup.mjs'
if (!existsSync(binary)) process.env.NEWSMAN_PORTABLE_MEDIA = '1'
