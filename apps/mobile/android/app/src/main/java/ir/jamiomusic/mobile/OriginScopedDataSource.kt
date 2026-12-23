package ir.jamiomusic.mobile

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** Re-evaluate credentials at EVERY HTTP hop, including HLS children/redirects. */
class OriginScopedDataSource(
  private val credentials: () -> Pair<String, Map<String, String>>,
) : BaseDataSource(true) {
  private var connection: HttpURLConnection? = null
  private var input: InputStream? = null
  private var remaining = C.LENGTH_UNSET.toLong()
  private var opened = false

  override fun open(dataSpec: DataSpec): Long {
    transferInitializing(dataSpec)
    try {
      var target = URL(dataSpec.uri.toString())
      for (hop in 0..5) {
        if (target.protocol !in setOf("https", "http") || target.userInfo != null) throw IOException("Invalid media URL")
        val conn = (target.openConnection() as HttpURLConnection).apply {
          instanceFollowRedirects = false
          connectTimeout = 15_000
          readTimeout = 30_000
          requestMethod = "GET"
          setRequestProperty("Accept-Encoding", "identity")
        }
        connection = conn
        // Request-specific headers are never a way around the origin policy.
        dataSpec.httpRequestHeaders.forEach { (key, value) ->
          if (key.lowercase() !in setOf("authorization", "cookie", "proxy-authorization", "x-profile-id")) conn.setRequestProperty(key, value)
        }
        val (origin, headers) = credentials()
        if (sameOrigin(target, origin)) headers.forEach { (key, value) ->
          if (key.lowercase() in setOf("authorization", "x-profile-id") && !value.contains('\r') && !value.contains('\n')) conn.setRequestProperty(key, value)
        }
        if (dataSpec.position > 0 || dataSpec.length != C.LENGTH_UNSET.toLong()) {
          val end = if (dataSpec.length == C.LENGTH_UNSET.toLong()) "" else (dataSpec.position + dataSpec.length - 1).toString()
          conn.setRequestProperty("Range", "bytes=${dataSpec.position}-$end")
        }
        val status = conn.responseCode
        if (status in setOf(301, 302, 303, 307, 308)) {
          val location = conn.getHeaderField("Location") ?: throw IOException("Missing media redirect")
          val next = URL(target, location)
          conn.disconnect()
          connection = null
          if (target.protocol == "https" && next.protocol != "https") throw IOException("Insecure media redirect")
          target = next
          continue
        }
        if (status !in 200..299) throw IOException("Media HTTP $status")
        input = conn.inputStream
        val skip = if (status == 200) dataSpec.position else 0L
        var toSkip = skip
        val buffer = ByteArray(8192)
        while (toSkip > 0) {
          val count = input!!.read(buffer, 0, minOf(buffer.size.toLong(), toSkip).toInt())
          if (count == -1) throw IOException("Media position beyond end")
          toSkip -= count
        }
        val length = conn.getHeaderField("Content-Length")?.toLongOrNull() ?: C.LENGTH_UNSET.toLong()
        remaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.length
          else if (length >= 0) (length - skip).coerceAtLeast(0L) else C.LENGTH_UNSET.toLong()
        opened = true
        transferStarted(dataSpec)
        return remaining
      }
      throw IOException("Too many media redirects")
    } catch (error: Exception) {
      close()
      throw if (error is IOException) error else IOException("Media connection failed", error)
    }
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    if (length == 0) return 0
    if (remaining == 0L) return C.RESULT_END_OF_INPUT
    val count = input?.read(buffer, offset, if (remaining < 0) length else minOf(length.toLong(), remaining).toInt()) ?: C.RESULT_END_OF_INPUT
    if (count > 0) {
      if (remaining >= 0) remaining -= count
      bytesTransferred(count)
    }
    return count
  }

  override fun getUri(): Uri? = connection?.url?.toString()?.let(Uri::parse)
  override fun getResponseHeaders(): Map<String, List<String>> = connection?.headerFields
    ?.filterKeys { it != null }?.mapKeys { it.key!! } ?: emptyMap()

  override fun close() {
    try { input?.close() } finally {
      input = null
      connection?.disconnect()
      connection = null
      if (opened) { opened = false; transferEnded() }
    }
  }

  private fun sameOrigin(target: URL, origin: String): Boolean = runCatching {
    val api = URL(origin)
    api.userInfo == null && target.protocol.equals(api.protocol, true) && target.host.equals(api.host, true) &&
      (if (target.port == -1) target.defaultPort else target.port) == (if (api.port == -1) api.defaultPort else api.port)
  }.getOrDefault(false)
}
