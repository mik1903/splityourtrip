package com.splityourtrip

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.util.concurrent.Executors

class SplitOcrModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    companion object {
        const val NAME = "SplitOcr"
        const val PREFS_NAME = "SplitSharedData"
        const val SHORTCUTS_META_PREFS = "SplitShareShortcutsMeta"
        const val KEY_IMAGE_URI = "shared_image_uri"
        const val KEY_SHARED_TEXT = "shared_text"
        const val KEY_SHARE_MODE = "shared_mode"
        const val KEY_SHORTCUT_ID = "shared_shortcut_id"
        const val KEY_SHORTCUTS_META_JSON = "shortcuts_meta_json"
        const val DIRECT_SHARE_CATEGORY = "com.splityourtrip.category.DIRECT_SHARE_TARGET"

        var sharedImageUri: String? = null
        var sharedText: String? = null
        var sharedMode: String? = null
        var sharedShortcutId: String? = null
        private var instance: SplitOcrModule? = null

        fun handleIncomingShareIntent(context: android.content.Context?, intent: Intent?): Boolean {
            if (intent == null) return false
            val action = intent.action
            val explicitShortcut = intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)
                ?: intent.getStringExtra("android.intent.extra.shortcut.ID")
                ?: intent.getStringExtra("share_shortcut_id")

            if (Intent.ACTION_SEND != action && Intent.ACTION_SEND_MULTIPLE != action && explicitShortcut.isNullOrBlank()) {
                return false
            }

            var uriStr: String? = null
            var textStr: String? = intent.getStringExtra(Intent.EXTRA_TEXT)

            // 1. Try single extra stream (Uri)
            if (Intent.ACTION_SEND == action) {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                }
                uriStr = uri?.toString()
            }

            // 2. Try multiple extra stream (ArrayList<Uri>)
            if (uriStr == null && Intent.ACTION_SEND_MULTIPLE == action) {
                val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                }
                if (!list.isNullOrEmpty()) {
                    uriStr = list[0]?.toString()
                }
            }

            // 3. Try ClipData (Google Photos, GPay, PhonePe, Samsung Gallery)
            if (uriStr == null && intent.clipData != null && intent.clipData!!.itemCount > 0) {
                for (i in 0 until intent.clipData!!.itemCount) {
                    val item = intent.clipData!!.getItemAt(i)
                    val clipUri = item.uri
                    if (clipUri != null) {
                        uriStr = clipUri.toString()
                        break
                    }
                }
            }

            // 4. Try intent.data (direct URI)
            if (uriStr == null && intent.data != null) {
                uriStr = intent.data?.toString()
            }

            // 5. Try shared text from ClipData
            if (textStr == null && intent.clipData != null && intent.clipData!!.itemCount > 0) {
                val itemText = intent.clipData!!.getItemAt(0).text
                if (!itemText.isNullOrBlank()) {
                    textStr = itemText.toString()
                }
            }

            val componentClass = intent.component?.className ?: ""
            val resolvedMode = when {
                !explicitShortcut.isNullOrBlank() -> "instant_split"
                componentClass.endsWith("ShareDirectSplitActivity") -> "instant_split"
                !intent.getStringExtra("share_mode").isNullOrBlank() -> intent.getStringExtra("share_mode")
                else -> "manual_review"
            }

            android.util.Log.d(
                "SplitOcrModule",
                "handleIncomingShareIntent: action=$action uri=$uriStr mode=$resolvedMode shortcut=$explicitShortcut component=$componentClass"
            )

            if (uriStr != null || textStr != null || !explicitShortcut.isNullOrBlank()) {
                notifySharedDataReceived(context, uriStr, textStr, resolvedMode, explicitShortcut)
                return true
            }
            return false
        }

        fun notifySharedDataReceived(
            context: android.content.Context?,
            uri: String?,
            text: String?,
            mode: String? = null,
            shortcutId: String? = null
        ) {
            sharedImageUri = uri
            sharedText = text
            sharedMode = mode
            sharedShortcutId = shortcutId

            if (context != null) {
                try {
                    val prefs = context.getSharedPreferences(PREFS_NAME, android.content.Context.MODE_PRIVATE)
                    prefs.edit()
                        .putString(KEY_IMAGE_URI, uri)
                        .putString(KEY_SHARED_TEXT, text)
                        .putString(KEY_SHARE_MODE, mode)
                        .putString(KEY_SHORTCUT_ID, shortcutId)
                        .apply()
                } catch (e: Exception) {
                    android.util.Log.e("SplitOcrModule", "Error saving shared data to SharedPreferences", e)
                }
            }

            instance?.sendSharedDataEvent()
        }

        fun clearSharedDataSync(context: android.content.Context?) {
            sharedImageUri = null
            sharedText = null
            sharedMode = null
            sharedShortcutId = null
            if (context != null) {
                try {
                    val prefs = context.getSharedPreferences(PREFS_NAME, android.content.Context.MODE_PRIVATE)
                    prefs.edit()
                        .remove(KEY_IMAGE_URI)
                        .remove(KEY_SHARED_TEXT)
                        .remove(KEY_SHARE_MODE)
                        .remove(KEY_SHORTCUT_ID)
                        .apply()
                } catch (e: Exception) {
                    android.util.Log.e("SplitOcrModule", "Error clearing shared data in clearSharedDataSync", e)
                }
            }
        }
    }

    private val recognizer by lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }
    private val ocrExecutor = Executors.newSingleThreadExecutor()

    init {
        instance = this
        reactContext.addActivityEventListener(this)

        if (sharedImageUri == null && sharedText == null && sharedShortcutId == null) {
            try {
                val prefs = reactContext.getSharedPreferences(PREFS_NAME, android.content.Context.MODE_PRIVATE)
                sharedImageUri = prefs.getString(KEY_IMAGE_URI, null)
                sharedText = prefs.getString(KEY_SHARED_TEXT, null)
                sharedMode = prefs.getString(KEY_SHARE_MODE, null)
                sharedShortcutId = prefs.getString(KEY_SHORTCUT_ID, null)
            } catch (e: Exception) {
                android.util.Log.e("SplitOcrModule", "Error restoring shared data", e)
            }
        }
    }

    override fun initialize() {
        super.initialize()
        // Pre-warm ML Kit text recognizer off the JS/UI thread to eliminate first-scan cold start
        ocrExecutor.execute {
            try {
                recognizer
            } catch (_: Exception) {}
        }
        if (sharedImageUri != null || sharedText != null || sharedShortcutId != null) {
            reactContext.runOnJSQueueThread {
                sendSharedDataEvent()
            }
        }
    }

    override fun getName(): String = NAME

    private fun getRotationDegrees(exif: ExifInterface?): Int {
        if (exif == null) return 0
        return when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90
            ExifInterface.ORIENTATION_ROTATE_180 -> 180
            ExifInterface.ORIENTATION_ROTATE_270 -> 270
            else -> 0
        }
    }

    private fun computeInSampleSize(outWidth: Int, outHeight: Int): Int {
        if (outWidth <= 0 || outHeight <= 0) return 1
        var sampleSize = 1
        val maxDim = Math.max(outWidth, outHeight)
        val minDim = Math.min(outWidth, outHeight)
        while (maxDim / sampleSize > 1500 && minDim / sampleSize > 850) {
            sampleSize *= 2
        }
        return sampleSize
    }

    private data class LoadedInput(
        val image: InputImage,
        val uprightBitmap: Bitmap?
    )

    private fun toUprightBitmap(bitmap: Bitmap, rotation: Int): Bitmap {
        if (rotation == 0) return bitmap
        val matrix = Matrix().apply { postRotate(rotation.toFloat()) }
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }

    private fun createInputImage(imageUriString: String): LoadedInput {
        if (imageUriString.startsWith("content://")) {
            val contentUri = Uri.parse(imageUriString)
            try {
                val boundsOptions = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                reactContext.contentResolver.openInputStream(contentUri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, boundsOptions)
                }
                val sampleSize = computeInSampleSize(boundsOptions.outWidth, boundsOptions.outHeight)
                val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                val bitmap = reactContext.contentResolver.openInputStream(contentUri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, decodeOptions)
                }
                if (bitmap != null) {
                    val exif = try {
                        reactContext.contentResolver.openInputStream(contentUri)?.use { exifStream ->
                            ExifInterface(exifStream)
                        }
                    } catch (e: Exception) {
                        null
                    }
                    val rotation = getRotationDegrees(exif)
                    val upright = toUprightBitmap(bitmap, rotation)
                    return LoadedInput(InputImage.fromBitmap(upright, 0), upright)
                }
            } catch (_: Exception) {
                // Fallback to InputImage.fromFilePath below
            }
            return LoadedInput(InputImage.fromFilePath(reactContext, contentUri), null)
        }

        // File path or file:// URI
        val cleanPath = when {
            imageUriString.startsWith("file://") -> Uri.parse(imageUriString).path ?: imageUriString.removePrefix("file://")
            else -> imageUriString
        }

        val file = File(cleanPath)
        if (!file.exists()) {
            throw IllegalArgumentException("File does not exist at path: $cleanPath")
        }

        // Decode bounds to prevent OOM and avoid slow full-res ML Kit passes on high-MP photos
        val boundsOptions = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, boundsOptions)
        val sampleSize = computeInSampleSize(boundsOptions.outWidth, boundsOptions.outHeight)

        val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val bitmap = BitmapFactory.decodeFile(file.absolutePath, decodeOptions)
            ?: throw IllegalStateException("Could not decode bitmap from file: $cleanPath")

        val exif = try {
            ExifInterface(file.absolutePath)
        } catch (e: Exception) {
            null
        }
        val rotation = getRotationDegrees(exif)
        val upright = toUprightBitmap(bitmap, rotation)
        return LoadedInput(InputImage.fromBitmap(upright, 0), upright)
    }

    private fun pixelLuma(argb: Int): Int {
        val r = (argb ushr 16) and 0xFF
        val g = (argb ushr 8) and 0xFF
        val b = argb and 0xFF
        return (299 * r + 587 * g + 114 * b) / 1000
    }

    /**
     * Visually distinguishes the Indian Rupee glyph (₹) from '7' and '2' using pixel geometry.
     * ₹ has two horizontal bars (top + upper-mid) separated by a background gap and a narrow tail;
     * '7' lacks the mid horizontal bar, and '2' has a wide flat horizontal base bar.
     */
    private fun isRupeeGlyphBitmap(bitmap: Bitmap?, box: Rect?): Boolean {
        if (bitmap == null || box == null || bitmap.isRecycled) return false
        val x0 = box.left.coerceIn(0, bitmap.width)
        val y0 = box.top.coerceIn(0, bitmap.height)
        val x1 = box.right.coerceIn(0, bitmap.width)
        val y1 = box.bottom.coerceIn(0, bitmap.height)
        val bw = x1 - x0
        val bh = y1 - y0
        if (bw < 5 || bh < 8 || bw > 400 || bh > 400) return false

        val mx0 = (x0 - 1).coerceAtLeast(0)
        val my0 = (y0 - 1).coerceAtLeast(0)
        val mx1 = (x1 + 1).coerceAtMost(bitmap.width)
        val my1 = (y1 + 1).coerceAtMost(bitmap.height)
        val mw = mx1 - mx0
        val mh = my1 - my0
        if (mw <= 0 || mh <= 0) return false

        val pixels = IntArray(mw * mh)
        bitmap.getPixels(pixels, 0, mw, mx0, my0, mw, mh)

        val borderLumas = IntArray(2 * mw + 2 * mh)
        var bi = 0
        for (x in 0 until mw) {
            borderLumas[bi++] = pixelLuma(pixels[x])
            borderLumas[bi++] = pixelLuma(pixels[(mh - 1) * mw + x])
        }
        for (y in 0 until mh) {
            borderLumas[bi++] = pixelLuma(pixels[y * mw])
            borderLumas[bi++] = pixelLuma(pixels[y * mw + (mw - 1)])
        }
        borderLumas.sort(0, bi)
        val bgLuma = borderLumas[bi / 2]

        val ox = x0 - mx0
        val oy = y0 - my0
        val diffs = IntArray(bw * bh)
        var maxDiff = 0
        for (y in 0 until bh) {
            val rowOff = (oy + y) * mw + ox
            val dstOff = y * bw
            for (x in 0 until bw) {
                val d = Math.abs(pixelLuma(pixels[rowOff + x]) - bgLuma)
                diffs[dstOff + x] = d
                if (d > maxDiff) maxDiff = d
            }
        }
        if (maxDiff < 28) return false

        val thr = maxDiff * 0.35
        var minFx = bw
        var maxFx = -1
        var minFy = bh
        var maxFy = -1
        for (y in 0 until bh) {
            val dstOff = y * bw
            for (x in 0 until bw) {
                if (diffs[dstOff + x] >= thr) {
                    if (x < minFx) minFx = x
                    if (x > maxFx) maxFx = x
                    if (y < minFy) minFy = y
                    if (y > maxFy) maxFy = y
                }
            }
        }
        val cw = maxFx - minFx + 1
        val ch = maxFy - minFy + 1
        if (cw < 4 || ch < 7) return false

        val cov = DoubleArray(ch)
        for (y in 0 until ch) {
            val dstOff = (minFy + y) * bw
            var cnt = 0
            for (x in minFx..maxFx) {
                if (diffs[dstOff + x] >= thr) cnt++
            }
            cov[y] = cnt.toDouble() / cw
        }

        val tEnd = Math.max(1, (ch * 0.25).toInt())
        val mStart = ((ch * 0.22).toInt()).coerceAtMost(ch - 1)
        val mEnd = Math.max(mStart + 1, (ch * 0.58).toInt().coerceAtMost(ch))
        val bStart = ((ch * 0.78).toInt()).coerceAtMost(ch - 1)

        var topIdx = 0
        var topC = cov[0]
        for (i in 1 until tEnd) {
            if (cov[i] > topC) {
                topC = cov[i]
                topIdx = i
            }
        }

        var midIdx = mStart
        var midC = cov[mStart]
        for (i in (mStart + 1) until mEnd) {
            if (cov[i] > midC) {
                midC = cov[i]
                midIdx = i
            }
        }

        var botC = 0.0
        for (i in bStart until ch) {
            if (cov[i] > botC) botC = cov[i]
        }

        var gapC = 1.0
        if (midIdx > topIdx) {
            for (i in topIdx..midIdx) {
                if (cov[i] < gapC) gapC = cov[i]
            }
        }

        return topC >= 0.60 && midC >= 0.60 && gapC <= 0.54 && botC <= 0.58
    }

    private fun reconstructLineText(line: Text.Line, bitmap: Bitmap?): String {
        val elements = line.elements
        if (elements.isEmpty()) return line.text

        val sb = StringBuilder()
        for (i in elements.indices) {
            if (i > 0) sb.append(' ')
            val el = elements[i]
            val t = el.text
            var replaced: String? = null

            if ((t == "7" || t == "2" || t == "?" || t == "F" || t == "T") &&
                i + 1 < elements.size &&
                elements[i + 1].text.firstOrNull()?.isDigit() == true
            ) {
                if (isRupeeGlyphBitmap(bitmap, el.boundingBox)) {
                    replaced = "₹"
                }
            } else if ((t == "₹7" || t == "₹2" || t == "\u20B97" || t == "\u20B92") &&
                i + 1 < elements.size &&
                elements[i + 1].text.firstOrNull()?.isDigit() == true
            ) {
                val syms = el.symbols
                if (syms.size >= 2 && isRupeeGlyphBitmap(bitmap, syms[1].boundingBox)) {
                    replaced = "₹"
                }
            } else if ((t.startsWith("7") || t.startsWith("2")) &&
                t.length >= 2 &&
                Regex("^[72][\\d,]*(?:\\.\\d{1,2})?$").matches(t)
            ) {
                val syms = el.symbols
                if (syms.size >= 2 && (syms[0].text == "7" || syms[0].text == "2") &&
                    isRupeeGlyphBitmap(bitmap, syms[0].boundingBox)
                ) {
                    replaced = "₹ " + t.substring(1).trimStart(',')
                }
            } else if (t.length >= 3 && Regex("^[₹\\u20B9][72][\\d,]*(?:\\.\\d{1,2})?$").matches(t)) {
                val syms = el.symbols
                if (syms.size >= 3 && (syms[1].text == "7" || syms[1].text == "2") &&
                    isRupeeGlyphBitmap(bitmap, syms[1].boundingBox)
                ) {
                    replaced = "₹ " + t.substring(2).trimStart(',')
                }
            }

            sb.append(replaced ?: t)
        }
        return sb.toString()
    }

    private data class RowCluster(
        val lines: MutableList<Text.Line>,
        var midYSum: Double,
        var count: Int,
        var maxHeight: Int
    ) {
        val midY: Double get() = midYSum / count
    }

    private fun buildSpatiallyReconstructedText(visionText: Text, bitmap: Bitmap?): String {
        val allLines = mutableListOf<Text.Line>()
        for (block in visionText.textBlocks) {
            allLines.addAll(block.lines)
        }

        if (allLines.isEmpty()) {
            return visionText.text ?: ""
        }

        // Sort lines primarily by top Y position
        val sortedLines = allLines.sortedWith(compareBy({ it.boundingBox?.top ?: 0 }, { it.boundingBox?.left ?: 0 }))

        // Cluster lines into rows based on vertical proximity in O(N * rows) with O(1) midpoint lookup
        val rows = mutableListOf<RowCluster>()
        val unboxed = mutableListOf<String>()
        for (line in sortedLines) {
            val box = line.boundingBox
            if (box == null) {
                if (line.text.isNotBlank()) unboxed.add(line.text)
                continue
            }
            val lineMidY = (box.top + box.bottom) / 2.0
            val lineHeight = (box.bottom - box.top).coerceAtLeast(10)

            val matchingRow = rows.find { row ->
                val tolerance = Math.max(lineHeight, row.maxHeight) * 0.55
                Math.abs(lineMidY - row.midY) <= tolerance
            }
            if (matchingRow != null) {
                matchingRow.lines.add(line)
                matchingRow.midYSum += lineMidY
                matchingRow.count += 1
                if (lineHeight > matchingRow.maxHeight) matchingRow.maxHeight = lineHeight
            } else {
                rows.add(RowCluster(mutableListOf(line), lineMidY, 1, lineHeight))
            }
        }

        val sb = StringBuilder()
        for (row in rows) {
            if (row.lines.size > 1) {
                row.lines.sortBy { it.boundingBox?.left ?: 0 }
            }
            val lineTexts = row.lines.map { reconstructLineText(it, bitmap).trim() }
            for (i in row.lines.indices) {
                if (i > 0) sb.append("   ")
                var lt = lineTexts[i]
                if ((lt == "7" || lt == "2" || lt == "?" || lt == "F" || lt == "T") &&
                    i + 1 < lineTexts.size &&
                    lineTexts[i + 1].firstOrNull()?.isDigit() == true &&
                    isRupeeGlyphBitmap(bitmap, row.lines[i].boundingBox)
                ) {
                    lt = "₹"
                }
                sb.append(lt)
            }
            sb.append('\n')
        }
        for (extra in unboxed) {
            sb.append(extra).append('\n')
        }

        val spatial = sb.toString().trim()
        return if (spatial.isNotBlank()) spatial else (visionText.text ?: "").trim()
    }

    @ReactMethod
    fun recognizeText(imageUriString: String?, promise: Promise) {
        if (imageUriString.isNullOrBlank()) {
            promise.resolve("")
            return
        }

        ocrExecutor.execute {
            try {
                val loaded = createInputImage(imageUriString)
                recognizer.process(loaded.image)
                    .addOnSuccessListener { visionText ->
                        val combinedText = buildSpatiallyReconstructedText(visionText, loaded.uprightBitmap)
                        promise.resolve(combinedText)
                    }
                    .addOnFailureListener { exception ->
                        android.util.Log.w("SplitOcrModule", "ML Kit OCR failed: ${exception.message}")
                        promise.resolve("")
                    }
            } catch (e: Exception) {
                android.util.Log.e("SplitOcrModule", "Error loading image for OCR: $imageUriString", e)
                promise.resolve("")
            }
        }
    }

    private fun ensureSharedDataLoaded() {
        if (sharedImageUri == null && sharedText == null && sharedShortcutId == null) {
            try {
                val prefs = reactContext.getSharedPreferences(PREFS_NAME, android.content.Context.MODE_PRIVATE)
                sharedImageUri = prefs.getString(KEY_IMAGE_URI, null)
                sharedText = prefs.getString(KEY_SHARED_TEXT, null)
                sharedMode = prefs.getString(KEY_SHARE_MODE, null)
                sharedShortcutId = prefs.getString(KEY_SHORTCUT_ID, null)
            } catch (e: Exception) {
                android.util.Log.e("SplitOcrModule", "Error reading SharedPreferences in ensureSharedDataLoaded", e)
            }
        }
    }

    private fun buildSharedDataMap(): WritableMap {
        val map: WritableMap = Arguments.createMap()
        map.putString("imageUri", sharedImageUri)
        map.putString("sharedText", sharedText)
        map.putString("shareMode", sharedMode)
        map.putString("shortcutId", sharedShortcutId)

        val sid = sharedShortcutId
        if (!sid.isNullOrBlank()) {
            try {
                val metaPrefs = reactContext.getSharedPreferences(SHORTCUTS_META_PREFS, android.content.Context.MODE_PRIVATE)
                val raw = metaPrefs.getString(KEY_SHORTCUTS_META_JSON, null)
                if (!raw.isNullOrBlank()) {
                    val arr = JSONArray(raw)
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        if (obj.optString("id") == sid) {
                            map.putString("targetKind", obj.optString("kind").takeIf { it.isNotBlank() })
                            map.putString("targetId", obj.optString("targetId").takeIf { it.isNotBlank() })
                            map.putString("targetName", obj.optString("title").takeIf { it.isNotBlank() })
                            map.putString("targetTripId", obj.optString("tripId").takeIf { it.isNotBlank() })
                            map.putString("targetPhone", obj.optString("phone").takeIf { it.isNotBlank() })
                            map.putString("targetProfileId", obj.optString("profileId").takeIf { it.isNotBlank() })
                            break
                        }
                    }
                }
            } catch (e: Exception) {
                android.util.Log.e("SplitOcrModule", "Error reading shortcut metadata", e)
            }
        }
        return map
    }

    @ReactMethod
    fun getSharedImageUri(promise: Promise) {
        ensureSharedDataLoaded()
        promise.resolve(sharedImageUri)
    }

    @ReactMethod
    fun getSharedText(promise: Promise) {
        ensureSharedDataLoaded()
        promise.resolve(sharedText)
    }

    @ReactMethod
    fun getSharedData(promise: Promise) {
        ensureSharedDataLoaded()
        promise.resolve(buildSharedDataMap())
    }

    @ReactMethod
    fun clearSharedData(promise: Promise) {
        clearSharedDataSync(reactContext)
        promise.resolve(null)
    }

    private fun createShareShortcutIcon(label: String, colorHex: String, isTrip: Boolean): IconCompat {
        val size = 192
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        bgPaint.color = try {
            Color.parseColor(colorHex)
        } catch (_: Exception) {
            Color.parseColor(if (isTrip) "#2B2F36" else "#6366F1")
        }
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, bgPaint)

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        borderPaint.style = Paint.Style.STROKE
        borderPaint.strokeWidth = 6f
        borderPaint.color = Color.argb(65, 255, 255, 255)
        canvas.drawCircle(size / 2f, size / 2f, size / 2f - 3f, borderPaint)

        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        textPaint.color = Color.WHITE
        textPaint.textAlign = Paint.Align.CENTER
        textPaint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        val alphaParts = label
            .replace(Regex("[^A-Za-z0-9\\s]"), " ")
            .trim()
            .split(Regex("\\s+"))
            .filter { it.isNotEmpty() }
        val badgeText = if (alphaParts.isNotEmpty()) {
            alphaParts.take(2).joinToString("") { it.substring(0, 1).uppercase() }
        } else {
            if (isTrip) "TR" else "SP"
        }
        textPaint.textSize = if (badgeText.length > 1) 66f else 78f
        val yPos = size / 2f - (textPaint.descent() + textPaint.ascent()) / 2f
        canvas.drawText(badgeText, size / 2f, yPos, textPaint)

        return IconCompat.createWithBitmap(bitmap)
    }

    @ReactMethod
    fun syncShareShortcuts(shortcutsJson: String, promise: Promise) {
        try {
            val metaPrefs = reactContext.getSharedPreferences(SHORTCUTS_META_PREFS, android.content.Context.MODE_PRIVATE)
            metaPrefs.edit().putString(KEY_SHORTCUTS_META_JSON, shortcutsJson).apply()

            Thread {
                try {
                    val arr = JSONArray(shortcutsJson)
                    val maxAllowed = ShortcutManagerCompat.getMaxShortcutCountPerActivity(reactContext).coerceIn(1, 4)
                    val shortcuts = ArrayList<ShortcutInfoCompat>()
                    val shareCategories = setOf(DIRECT_SHARE_CATEGORY)

                    for (i in 0 until minOf(arr.length(), maxAllowed)) {
                        val obj: JSONObject = arr.optJSONObject(i) ?: continue
                        val id = obj.optString("id").trim()
                        val title = obj.optString("title").trim()
                        if (id.isEmpty() || title.isEmpty()) continue

                        val kind = obj.optString("kind", "friend")
                        val isTrip = kind == "trip"
                        val colorHex = obj.optString("colorHex", if (isTrip) "#2B2F36" else "#6366F1")
                        val shortTitle = if (title.length > 18) title.substring(0, 17).trim() + "…" else title
                        val longTitle = "$title · 50/50 Split"

                        val launchIntent = Intent(reactContext, MainActivity::class.java).apply {
                            action = Intent.ACTION_SEND
                            putExtra("share_mode", "instant_split")
                            putExtra("share_shortcut_id", id)
                            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        }

                        val person = Person.Builder()
                            .setName(shortTitle)
                            .setIcon(createShareShortcutIcon(title, colorHex, isTrip))
                            .build()

                        val shortcut = ShortcutInfoCompat.Builder(reactContext, id)
                            .setShortLabel(shortTitle)
                            .setLongLabel(longTitle)
                            .setIcon(createShareShortcutIcon(title, colorHex, isTrip))
                            .setPerson(person)
                            .setCategories(shareCategories)
                            .setLongLived(true)
                            .setRank(i)
                            .setIntent(launchIntent)
                            .build()

                        shortcuts.add(shortcut)
                    }

                    ShortcutManagerCompat.removeAllDynamicShortcuts(reactContext)
                    if (shortcuts.isNotEmpty()) {
                        ShortcutManagerCompat.setDynamicShortcuts(reactContext, shortcuts)
                        // Push in reverse order so rank 0 stays highest priority in chooser
                        for (s in shortcuts.asReversed()) {
                            ShortcutManagerCompat.pushDynamicShortcut(reactContext, s)
                        }
                    }
                    promise.resolve(shortcuts.size)
                } catch (e: Exception) {
                    android.util.Log.e("SplitOcrModule", "Error publishing Android Direct Share shortcuts", e)
                    promise.resolve(0)
                }
            }.start()
        } catch (e: Exception) {
            android.util.Log.e("SplitOcrModule", "Error storing share shortcuts metadata", e)
            promise.resolve(0)
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN built-in NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN built-in NativeEventEmitter
    }

    @ReactMethod
    fun updateWidgetStatus(statusText: String, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("SplitYourTripWidget", android.content.Context.MODE_PRIVATE)
            prefs.edit().putString("widget_status_text", statusText).apply()
            SplitAiWidgetProvider.updateAllWidgets(reactContext, statusText)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun getPendingVoiceExpenses(promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("SplitYourTripPendingExpenses", android.content.Context.MODE_PRIVATE)
            val json = prefs.getString("pending_voice_expenses", "[]") ?: "[]"
            promise.resolve(json)
        } catch (e: Exception) {
            promise.reject("PENDING_EXPENSE_ERROR", e.message)
        }
    }

    @ReactMethod
    fun clearPendingVoiceExpenses(promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("SplitYourTripPendingExpenses", android.content.Context.MODE_PRIVATE)
            prefs.edit().remove("pending_voice_expenses").apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("PENDING_EXPENSE_CLEAR_ERROR", e.message)
        }
    }

    @ReactMethod
    fun updateWidgetActiveTrip(tripId: String, statusText: String?, promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("SplitYourTripWidget", android.content.Context.MODE_PRIVATE)
            val editor = prefs.edit().putString("active_trip_id", tripId)
            if (!statusText.isNullOrEmpty()) {
                editor.putString("widget_status_text", statusText)
                SplitAiWidgetProvider.updateAllWidgets(reactContext, statusText)
            }
            editor.apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun syncAssistantData(
        activeTripId: String?,
        activeTripName: String?,
        userId: String?,
        userToken: String?,
        tripsJson: String?,
        promise: Promise
    ) {
        try {
            val prefs = reactContext.getSharedPreferences("SplitYourTripWidget", android.content.Context.MODE_PRIVATE)
            val editor = prefs.edit()
            if (!activeTripId.isNullOrEmpty()) editor.putString("active_trip_id", activeTripId) else editor.remove("active_trip_id")
            if (!activeTripName.isNullOrEmpty()) editor.putString("active_trip_name", activeTripName) else editor.remove("active_trip_name")
            if (!userId.isNullOrEmpty()) editor.putString("user_id", userId) else editor.remove("user_id")
            if (!userToken.isNullOrEmpty()) editor.putString("user_token", userToken) else editor.remove("user_token")
            if (!tripsJson.isNullOrEmpty()) editor.putString("trips_json", tripsJson) else editor.remove("trips_json")
            editor.apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("SYNC_ERROR", e.message)
        }
    }

    @ReactMethod
    fun clearAssistantData(promise: Promise) {
        try {
            val prefs = reactContext.getSharedPreferences("SplitYourTripWidget", android.content.Context.MODE_PRIVATE)
            prefs.edit()
                .remove("user_id")
                .remove("user_token")
                .remove("active_trip_id")
                .remove("active_trip_name")
                .remove("trips_json")
                .apply()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    override fun onActivityResult(activity: Activity?, requestCode: Int, resultCode: Int, data: Intent?) {}

    override fun onNewIntent(intent: Intent?) {
        intent?.let { handleIntent(it) }
    }

    fun handleIntent(intent: Intent) {
        handleIncomingShareIntent(reactContext, intent)
    }

    fun sendSharedDataEvent() {
        if (reactContext.hasActiveReactInstance()) {
            try {
                reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("onSharedDataReceived", buildSharedDataMap())
            } catch (e: Exception) {
                android.util.Log.e("SplitOcrModule", "Error emitting onSharedDataReceived event", e)
            }
        }
    }
}
