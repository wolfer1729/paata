package app.teraplayer;

import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Locale;

/** Song details stored inside MP3, FLAC and M4A files, reading only the parts that hold them. */
final class Tags {
    interface Source { /** Up to count bytes from a position; fewer at the end of the file. */ byte[] read(long at, int count) throws IOException; }

    private static final int START = 65536;
    private static final int LIMIT = 6_000_000; // more than this is not worth downloading

    String title = "", album = "", artist = "", track = "";
    byte[] cover;
    private final Source source;
    private final byte[] start;

    static Tags read(Source source, long size) throws IOException {
        Tags t = new Tags(source);
        try {
            if (t.is(t.start, 0, "ID3")) t.id3();
            else if (t.is(t.start, 0, "fLaC")) t.flac();
            else if (t.is(t.start, 4, "ftyp")) t.mp4();
            if (t.album.isEmpty() && t.title.isEmpty() && size > 128 && !t.is(t.start, 4, "ftyp") && !t.is(t.start, 0, "fLaC")) t.id3v1(size);
        } catch (IndexOutOfBoundsException | NegativeArraySizeException | IllegalArgumentException damaged) {
            // keep what was read before the damage
        }
        return t;
    }

    private Tags(Source source) throws IOException {
        this.source = source;
        start = source.read(0, START);
    }

    private byte[] bytes(long at, int count) throws IOException {
        if (at + count <= start.length) return Arrays.copyOfRange(start, (int) at, (int) at + count);
        if (at >= start.length) return source.read(at, count);
        byte[] rest = source.read(start.length, (int) (at + count - start.length));
        byte[] all = Arrays.copyOfRange(start, (int) at, start.length + rest.length);
        System.arraycopy(rest, 0, all, (int) (start.length - at), rest.length);
        return all;
    }

    private boolean is(byte[] b, int at, String text) {
        if (at + text.length() > b.length) return false;
        for (int i = 0; i < text.length(); i++) if ((b[at + i] & 255) != text.charAt(i)) return false;
        return true;
    }
    private static int big(byte[] b, int at, int count) {
        int n = 0;
        for (int i = 0; i < count; i++) n = n << 8 | b[at + i] & 255;
        return n;
    }
    private static int little(byte[] b, int at) { return Integer.reverseBytes(big(b, at, 4)); }
    private static int seven(byte[] b, int at) { return b[at] << 21 | b[at + 1] << 14 | b[at + 2] << 7 | b[at + 3]; }
    private static String text(byte[] b, int from, int to, Charset set) {
        String s = new String(b, from, Math.max(0, Math.min(to, b.length) - from), set);
        int end = s.indexOf('\0');
        return (end < 0 ? s : s.substring(0, end)).trim();
    }

    private void set(String name, String value) {
        if (value.isEmpty()) return;
        switch (name) {
            case "TIT2": case "TT2": case "TITLE": case "\u00a9nam": title = value; break;
            case "TALB": case "TAL": case "ALBUM": case "\u00a9alb": album = value; break;
            case "TPE1": case "TP1": case "ARTIST": case "\u00a9ART": artist = value; break;
            case "TRCK": case "TRK": case "TRACKNUMBER": track = value; break;
            default:
        }
    }

    // ---------- MP3 ----------

    private static byte[] resync(byte[] b) {
        byte[] out = new byte[b.length];
        int n = 0;
        for (int i = 0; i < b.length; i++) {
            out[n++] = b[i];
            if (b[i] == -1 && i + 1 < b.length && b[i + 1] == 0) i++;
        }
        return Arrays.copyOf(out, n);
    }

    private void id3() throws IOException {
        int version = start[3], flags = start[5];
        byte[] b = bytes(10, Math.min(seven(start, 6), LIMIT));
        if ((flags & 0x80) != 0 && version < 4) b = resync(b);
        int at = 0;
        if ((flags & 0x40) != 0 && version > 2) at = version == 4 ? seven(b, 0) : big(b, 0, 4) + 4;
        int name = version == 2 ? 3 : 4, head = version == 2 ? 6 : 10;
        while (at + head < b.length && b[at] != 0) {
            String id = text(b, at, at + name, StandardCharsets.ISO_8859_1);
            int size = version == 2 ? big(b, at + 3, 3) : version == 4 ? seven(b, at + 4) : big(b, at + 4, 4);
            if (size < 0) return;
            int from = at + head, options = version == 2 ? 0 : b[at + 9];
            at = from + size;
            if (size < 2 || at > b.length) continue;
            byte[] f = Arrays.copyOfRange(b, from, at);
            if (version == 4 && (options & 1) != 0) f = Arrays.copyOfRange(f, 4, f.length);
            if (version == 4 && (options & 2) != 0) f = resync(f);
            if (id.startsWith("T")) set(id, text(f, 1, f.length, charset(f[0])));
            else if (id.equals("APIC") || id.equals("PIC")) picture(f, id.equals("PIC"));
        }
    }

    private static Charset charset(int code) {
        return code == 1 ? StandardCharsets.UTF_16 : code == 2 ? StandardCharsets.UTF_16BE : code == 3 ? StandardCharsets.UTF_8 : StandardCharsets.ISO_8859_1;
    }

    private void picture(byte[] f, boolean old) {
        int at = 1;
        if (old) at += 3; else { while (f[at] != 0) at++; at++; }
        boolean front = f[at++] == 3;
        if (f[0] == 1 || f[0] == 2) { while (f[at] != 0 || f[at + 1] != 0) at += 2; at += 2; } else { while (f[at] != 0) at++; at++; }
        if (cover == null || front) cover = Arrays.copyOfRange(f, at, f.length);
    }

    private void id3v1(long size) throws IOException {
        byte[] b = source.read(size - 128, 128);
        if (b.length < 128 || !is(b, 0, "TAG")) return;
        set("TITLE", text(b, 3, 33, StandardCharsets.ISO_8859_1));
        set("ARTIST", text(b, 33, 63, StandardCharsets.ISO_8859_1));
        set("ALBUM", text(b, 63, 93, StandardCharsets.ISO_8859_1));
    }

    // ---------- FLAC ----------

    private void flac() throws IOException {
        long at = 4;
        for (boolean last = false; !last; ) {
            byte[] head = bytes(at, 4);
            last = head[0] < 0;
            int type = head[0] & 127, size = big(head, 1, 3);
            if ((type == 4 || type == 6) && size < LIMIT) {
                byte[] b = bytes(at + 4, size);
                if (type == 4) {
                    int p = 4 + little(b, 0), count = little(b, p);
                    p += 4;
                    for (int i = 0; i < count; i++) {
                        int length = little(b, p);
                        String s = text(b, p + 4, p + 4 + length, StandardCharsets.UTF_8);
                        int eq = s.indexOf('=');
                        if (eq > 0) set(s.substring(0, eq).toUpperCase(Locale.ROOT), s.substring(eq + 1));
                        p += 4 + length;
                    }
                } else {
                    int p = 8 + big(b, 4, 4);
                    p += 4 + big(b, p, 4) + 16;
                    if (cover == null || big(b, 0, 4) == 3) cover = Arrays.copyOfRange(b, p + 4, p + 4 + big(b, p, 4));
                }
            }
            at += 4 + size;
        }
    }

    // ---------- M4A ----------

    private void mp4() throws IOException {
        long at = 0;
        for (int i = 0; i < 50; i++) {
            byte[] head = bytes(at, 16);
            if (head.length < 16) return;
            long size = big(head, 0, 4) & 0xffffffffL;
            if (size == 1) size = (long) big(head, 8, 4) << 32 | big(head, 12, 4) & 0xffffffffL;
            if (is(head, 4, "moov")) {
                if (size < LIMIT) atoms(bytes(at + 8, (int) size - 8), 0, (int) size - 8);
                return;
            }
            if (size < 8) return;
            at += size;
        }
    }

    private void atoms(byte[] b, int at, int end) {
        while (at + 8 <= end) {
            int size = big(b, at, 4);
            if (size < 8 || at + size > end) return;
            if (is(b, at + 4, "udta") || is(b, at + 4, "ilst")) atoms(b, at + 8, at + size);
            else if (is(b, at + 4, "meta")) atoms(b, at + 12, at + size);
            else if (size > 24 && is(b, at + 12, "data")) {
                int from = at + 24, to = at + 8 + big(b, at + 8, 4);
                if (is(b, at + 4, "covr")) { if (cover == null) cover = Arrays.copyOfRange(b, from, to); }
                else if (is(b, at + 4, "trkn")) track = String.valueOf(big(b, from + 2, 2));
                else set(new String(b, at + 4, 4, StandardCharsets.ISO_8859_1), text(b, from, to, StandardCharsets.UTF_8));
            }
            at += size;
        }
    }
}
