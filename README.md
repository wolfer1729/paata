# Paata

An Android app that plays the video, music and pictures in TeraBox folder links you add.

## Install

1. On the phone, download `Paata.apk` from the [latest release](https://github.com/wolfer1729/paata/releases/latest) and open it. Android 8 or later.
2. Allow installs from that source when Android asks.
3. Tap the gear to sign in to TeraBox, then in **Sources** paste a TeraBox share link and press **Add link**.

Signing in is optional, but TeraBox may only play shared files for signed-in visitors. Any TeraBox account works. Being signed in to the TeraBox app does not count, because Android keeps apps' logins separate. Use your TeraBox email or phone number and password: Google usually refuses to log in inside apps. If the page does not open, choose another TeraBox address, because some networks block `terabox.com`.

## Use

- Tap the small player at the bottom for all the controls: speed, repeat, shuffle, quality, subtitles and full screen. Slide the player down, or tap the arrow, to go back.
- **Playlists**: tap ⋮ beside a song or video to add it to a playlist or play it next. Inside a playlist, ⋮ also moves or removes it. The ⋮ at the top adds everything shown.
- **Favourites**: tap the heart in the player, or ⋮ beside a song or video. **Recently played** keeps the last 100 things you played for more than five seconds. Both are at the top of **Playlists**.
- **Without internet**: choose **Save on this phone** in the ⋮ menu of a song or video, or in the ⋮ at the top for a whole album, artist, folder or playlist. **Playlists > Saved files** lists the copies and shows how saving goes. It continues with the screen off, and after a lost connection it goes on where it stopped. Copies stay when you sign out or remove a source, but uninstalling Paata deletes them. Subtitle files are not saved.
- **All media** lists everything from all your links, subfolders included. Tap **Music**, **Videos** or **Pictures** to see one kind. **Folders** shows the same links as folders.
- **Music** groups songs by album or movie, by artist, or by language, from the details inside each MP3, FLAC or M4A file. Songs that name no album are grouped by folder. All names are read first, then one cover for each album.
- Files rarely say their language, so Paata goes by the letters and words in names and folders. When a song that gives no clue starts playing, Paata asks for its language. To correct one, use **Set language** in the ⋮ menu of a song, album, artist or folder.
- To update, tap the gear at the top, then **Check for updates**. Paata only looks when you tap it.
- To add files from the phone, open the folder under **Folders > My TeraBox** and tap **Upload files here**. This opens TeraBox's own page: tap **Upload**, choose files, and stay there until it finishes.
- **Something stuck?** Slide the list down from the top and let go. This looks for new files, starts a stuck song or download again, and leaves music that plays well alone. If Paata itself no longer answers, it restarts.
- Links are also checked for new files when the app starts.
- For a link with a password, or when TeraBox wants a human check, press **Open on TeraBox**, finish there, then go back.
- Shared files play in original quality, so formats the phone cannot decode will not play.
- When signed in, your own files are under **Folders > My TeraBox**, where TeraBox's converted streams are used too. Open a folder there and press **Show this folder in All media** to add it as a source.
- To leave a folder out of All media and Music, open it under **Folders** and press **Remove this folder from All media**. This works for a whole link or any folder inside one. Nothing is deleted from TeraBox, and **Show this folder in All media** puts it back.
- **Themes**: tap the gear and choose one of 15. They change the colours of the whole app and how the player shows a song: a poster from edge to edge, a wide cover, a framed one, or a turning record. The home screen widget keeps its own look.
- **Bad connection?** A song that fails to start is tried again quietly, and goes on where it was when the internet comes back. When the next song in a list cannot be played at all, Paata skips it.
- **Home screen widget**: tap the gear, then **Add a widget**, and choose a size. Touch and hold the widget to stretch or shrink it: it shows the song that is playing with previous, play and next, and the cover when there is room. Shrunk to one cell it is only a play button. When Paata is closed, the buttons open Paata and play the last song. An enlarged Paata icon is not a widget: it only opens the app.
- Playback continues with the screen off or in another app, with controls on the lock screen. Swipe the app away from recent apps to stop it.
- If the phone stops it after a while, set the app's battery use to unrestricted in Android settings.
- Videos resume where you stopped.
- A UTF-8 `.srt` or `.vtt` file with the same name as the video, in the same folder, is used as subtitles.

## Limits

- It uses the undocumented interface behind TeraBox's website, so a change there can break it. Those calls are in `TeraBox.java`. Check that this use suits TeraBox's terms.
- Speed and available qualities depend on your TeraBox plan.
- Only add links to media you are allowed to watch.

## Credits

Includes [hls.js](https://github.com/video-dev/hls.js) (Apache License 2.0). Paata is not connected with TeraBox.

## Build

Needs Node.js and Android Studio.

```
npm install
npm run build
```

The first build creates `signing/`. **Back that folder up and never publish it**: Android only accepts updates signed with the same key. Raise `version` in `package.json` for each release.

## Test

`npm test` runs the app's screen and server on this computer against a fake TeraBox. First put [org.json](https://repo1.maven.org/maven2/org/json/json/20240303/json-20240303.jar) at `test/lib/json.jar`, and make clips in `test/media` with ffmpeg:

```
ffmpeg -f lavfi -i testsrc=s=640x360:r=24 -f lavfi -i sine -t 60 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart clip.mp4
ffmpeg -i clip.mp4 -c copy -f hls -hls_time 5 -hls_list_size 0 hls.m3u8
ffmpeg -i clip.mp4 -vn clip.mp3
ffmpeg -i clip.mp4 -frames:v 1 pic.png
ffmpeg -i clip.mp4 -frames:v 1 cover.jpg
ffmpeg -i clip.mp3 -i cover.jpg -map 0:a -map 1 -c copy -id3v2_version 3 -metadata album="Road Movie - www.Songs.com" -metadata track=2 one.mp3
ffmpeg -i clip.mp3 -i cover.jpg -map 0:a -map 1 -c copy -id3v2_version 4 -metadata album="ROAD MOVIE (Original Motion Picture Soundtrack)" -metadata track=1/2 two.mp3
```

Also make `tagged.mp3`, `tagged.flac` and `tagged.m4a` the same way, with title `పాట Song`, album `Movie`, artist `Singer`, track 7 and the cover.
