package com.splityourtrip

import android.app.appfunctions.AppFunctionException
import android.app.appfunctions.AppFunctionService
import android.app.appfunctions.ExecuteAppFunctionRequest
import android.app.appfunctions.ExecuteAppFunctionResponse
import android.app.appsearch.GenericDocument
import android.content.Context
import android.content.pm.SigningInfo
import android.database.sqlite.SQLiteDatabase
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.roundToLong

/**
 * Android 16 (API 36) AppFunctionService for SplitYourTrip.
 * Enables Gemini / system agents (and `adb shell cmd app_function execute-app-function`)
 * to add expenses and list trips headlessly without launching the full app UI.
 */
@RequiresApi(36)
class SplitYourTripAppFunctionService : AppFunctionService() {

    private data class TripInfo(val id: String, val name: String)

    private val executor = Executors.newSingleThreadExecutor()

    companion object {
        private const val SUPABASE_REST_URL = "https://hpjizujbzvwkxvfsoqqd.supabase.co/rest/v1"
        private const val SUPABASE_ANON_KEY =
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imhwaml6dWpienZ3a3h2ZnNvcXFkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0Mjc2NzksImV4cCI6MjA5NDAwMzY3OX0.9sbvx4gqUiDc4Kz41KMXylUiQsLTSST2bPhIxfUqdgE"
    }

    override fun onExecuteFunction(
        request: ExecuteAppFunctionRequest,
        callingPackage: String,
        callingPackageSigningInfo: SigningInfo,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<ExecuteAppFunctionResponse, AppFunctionException>
    ) {
        executor.execute {
            if (cancellationSignal.isCanceled) return@execute

            try {
                when (request.functionIdentifier) {
                    "addExpense", "com.splityourtrip.addExpense" -> {
                        val doc = handleAddExpense(request.parameters)
                        callback.onResult(ExecuteAppFunctionResponse(doc))
                    }
                    "listTrips", "com.splityourtrip.listTrips" -> {
                        val doc = handleListTrips()
                        callback.onResult(ExecuteAppFunctionResponse(doc))
                    }
                    else -> {
                        callback.onError(
                            AppFunctionException(
                                AppFunctionException.ERROR_FUNCTION_NOT_FOUND,
                                "Unknown function: ${request.functionIdentifier}"
                            )
                        )
                    }
                }
            } catch (e: AppFunctionException) {
                callback.onError(e)
            } catch (e: Exception) {
                callback.onError(
                    AppFunctionException(
                        AppFunctionException.ERROR_APP_UNKNOWN_ERROR,
                        e.localizedMessage ?: "Failed to execute app function"
                    )
                )
            }
        }
    }

    private fun handleAddExpense(params: GenericDocument): GenericDocument {
        val amountRupees = extractAmountRupees(params)
        if (amountRupees <= 0.0) {
            throw AppFunctionException(
                AppFunctionException.ERROR_INVALID_ARGUMENT,
                "A positive 'amount' (in rupees) is required."
            )
        }
        val amountPaise = (amountRupees * 100.0).roundToLong()

        val description = params.getPropertyString("description")?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: params.getPropertyString("title")?.trim()?.takeIf { it.isNotEmpty() }
            ?: "Quick Expense"

        val category = params.getPropertyString("category")?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "General"

        val requestedTripName = params.getPropertyString("tripName")?.trim()

        val (userId, trips) = resolveUserAndTrips()
        if (userId.isNullOrEmpty() || userId == "null" || userId == "local_user") {
            throw AppFunctionException(
                AppFunctionException.ERROR_DENIED,
                "Please sign in to SplitYourTrip first."
            )
        }

        val targetTrip = resolveTargetTrip(trips, requestedTripName)
            ?: throw AppFunctionException(
                AppFunctionException.ERROR_INVALID_ARGUMENT,
                "No active trip found. Please create a trip in SplitYourTrip first."
            )

        val expenseId = UUID.randomUUID().toString()
        val isoFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val isoDate = isoFormat.format(Date())

        saveExpenseToLocalQueue(expenseId, targetTrip.id, amountPaise, description, category, isoDate)
        val synced = postExpenseToSupabase(userId, expenseId, targetTrip.id, amountPaise, description, category, isoDate)

        val resultInner = GenericDocument.Builder<GenericDocument.Builder<*>>(
            "appfunctions",
            expenseId,
            "AddExpenseResult"
        )
            .setPropertyString("status", if (synced) "synced" else "queued_offline")
            .setPropertyString("expenseId", expenseId)
            .setPropertyString("tripId", targetTrip.id)
            .setPropertyString("tripName", targetTrip.name)
            .setPropertyString("description", description)
            .setPropertyString("category", category)
            .setPropertyLong("amountPaise", amountPaise)
            .setPropertyString(
                "message",
                "Added ₹${formatRupees(amountPaise)} for $description to ${targetTrip.name}."
            )
            .build()

        return GenericDocument.Builder<GenericDocument.Builder<*>>(
            "appfunctions",
            "response_$expenseId",
            "ExecuteAppFunctionResponse"
        )
            .setPropertyDocument(ExecuteAppFunctionResponse.PROPERTY_RETURN_VALUE, resultInner)
            .build()
    }

    private fun handleListTrips(): GenericDocument {
        val (userId, trips) = resolveUserAndTrips()
        if (userId.isNullOrEmpty() || userId == "null" || userId == "local_user") {
            throw AppFunctionException(
                AppFunctionException.ERROR_DENIED,
                "Please sign in to SplitYourTrip first."
            )
        }

        val names = trips.map { it.name }.toTypedArray()
        val resultInner = GenericDocument.Builder<GenericDocument.Builder<*>>(
            "appfunctions",
            "trips_${System.currentTimeMillis()}",
            "ListTripsResult"
        )
            .setPropertyString("count", trips.size.toString())
            .setPropertyString("tripNames", *names)
            .build()

        return GenericDocument.Builder<GenericDocument.Builder<*>>(
            "appfunctions",
            "response_trips",
            "ExecuteAppFunctionResponse"
        )
            .setPropertyDocument(ExecuteAppFunctionResponse.PROPERTY_RETURN_VALUE, resultInner)
            .build()
    }

    private fun extractAmountRupees(params: GenericDocument): Double {
        val dbl = params.getPropertyDouble("amount")
        if (dbl > 0.0) return dbl
        val lng = params.getPropertyLong("amount")
        if (lng > 0L) return lng.toDouble()
        val str = params.getPropertyString("amount")?.trim()
        return str?.toDoubleOrNull() ?: 0.0
    }

    private fun formatRupees(paise: Long): String {
        val whole = paise / 100
        val rem = paise % 100
        return if (rem == 0L) whole.toString() else String.format(Locale.US, "%d.%02d", whole, rem)
    }

    private fun resolveTargetTrip(trips: List<TripInfo>, requestedTripName: String?): TripInfo? {
        if (trips.isEmpty()) return null
        if (!requestedTripName.isNullOrEmpty()) {
            val q = requestedTripName.lowercase(Locale.US)
            trips.firstOrNull { it.name.lowercase(Locale.US) == q }?.let { return it }
            trips.firstOrNull { it.name.lowercase(Locale.US).contains(q) }?.let { return it }
        }
        val prefs = getSharedPreferences("SplitYourTripWidget", Context.MODE_PRIVATE)
        val activeId = prefs.getString("active_trip_id", null)
        if (!activeId.isNullOrEmpty()) {
            trips.firstOrNull { it.id == activeId }?.let { return it }
        }
        return trips.first()
    }

    private fun resolveUserAndTrips(): Pair<String?, List<TripInfo>> {
        val prefs = getSharedPreferences("SplitYourTripWidget", Context.MODE_PRIVATE)
        var userId = prefs.getString("user_id", null)
            ?.takeIf { it.isNotEmpty() && it != "null" && it != "local_user" }

        val trips = mutableListOf<TripInfo>()
        val tripsJsonStr = prefs.getString("trips_json", null)
        if (!tripsJsonStr.isNullOrEmpty()) {
            try {
                val arr = JSONArray(tripsJsonStr)
                for (i in 0 until arr.length()) {
                    val obj = arr.getJSONObject(i)
                    val id = obj.optString("id")
                    val name = obj.optString("name")
                    if (id.isNotEmpty() && name.isNotEmpty()) {
                        trips.add(TripInfo(id, name))
                    }
                }
            } catch (_: Exception) {}
        }

        if (userId.isNullOrEmpty() || trips.isEmpty()) {
            try {
                val dbFile = getDatabasePath("RKStorage")
                if (dbFile != null && dbFile.exists()) {
                    val db = SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READONLY)
                    db.rawQuery(
                        "SELECT key, value FROM catalystLocalStorage WHERE key LIKE '@splityourtrip_local_trips%' OR key LIKE 'sb-%-auth-token' LIMIT 10",
                        null
                    ).use { cursor ->
                        while (cursor.moveToNext()) {
                            val key = cursor.getString(0)
                            val value = cursor.getString(1)
                            if (key.contains("auth-token") && userId.isNullOrEmpty()) {
                                val uid = JSONObject(value).optJSONObject("user")?.optString("id")
                                if (!uid.isNullOrEmpty() && uid != "null") {
                                    userId = uid
                                }
                            } else if (key.startsWith("@splityourtrip_local_trips") && trips.isEmpty()) {
                                val arr = JSONArray(value)
                                for (i in 0 until arr.length()) {
                                    val obj = arr.getJSONObject(i)
                                    val id = obj.optString("id")
                                    val name = obj.optString("name")
                                    if (id.isNotEmpty() && name.isNotEmpty()) {
                                        trips.add(TripInfo(id, name))
                                    }
                                }
                            }
                        }
                    }
                    db.close()
                }
            } catch (_: Exception) {}
        }

        val resolvedUid = userId
        if (trips.isEmpty() && !resolvedUid.isNullOrEmpty()) {
            trips.addAll(fetchTripsFromSupabase(resolvedUid))
        }

        return Pair(resolvedUid, trips)
    }

    private fun fetchTripsFromSupabase(userId: String): List<TripInfo> {
        val result = mutableListOf<TripInfo>()
        try {
            val url = URL("$SUPABASE_REST_URL/trip_members?select=trip_id,trips(id,name)&profile_id=eq.$userId")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                connectTimeout = 5000
                readTimeout = 5000
            }
            if (conn.responseCode == 200) {
                val body = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                val arr = JSONArray(body)
                for (i in 0 until arr.length()) {
                    val tripObj = arr.getJSONObject(i).optJSONObject("trips") ?: continue
                    val id = tripObj.optString("id")
                    val name = tripObj.optString("name")
                    if (id.isNotEmpty() && name.isNotEmpty()) {
                        result.add(TripInfo(id, name))
                    }
                }
            }
            conn.disconnect()
        } catch (_: Exception) {}
        return result
    }

    private fun saveExpenseToLocalQueue(
        expenseId: String,
        tripId: String,
        amountPaise: Long,
        title: String,
        category: String,
        isoDate: String
    ) {
        try {
            val prefs = getSharedPreferences("SplitYourTripPendingExpenses", Context.MODE_PRIVATE)
            val arr = JSONArray(prefs.getString("pending_voice_expenses", "[]") ?: "[]")
            val item = JSONObject().apply {
                put("id", expenseId)
                put("trip_id", tripId)
                put("title", title)
                put("amount_paise", amountPaise)
                put("category", category)
                put("payer", "Me")
                put("split", "Equally")
                put("created_at", isoDate)
                put("synced", false)
            }
            arr.put(item)
            prefs.edit().putString("pending_voice_expenses", arr.toString()).apply()
        } catch (_: Exception) {}
    }

    private fun postExpenseToSupabase(
        userId: String,
        expenseId: String,
        tripId: String,
        amountPaise: Long,
        title: String,
        category: String,
        isoDate: String
    ): Boolean {
        return try {
            val conn = (URL("$SUPABASE_REST_URL/expenses").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Prefer", "return=minimal")
                doOutput = true
                connectTimeout = 6000
                readTimeout = 6000
            }
            val payload = JSONObject().apply {
                put("id", expenseId)
                put("trip_id", tripId)
                put("paid_by", userId)
                put("created_by", userId)
                put("amount", amountPaise)
                put("description", title)
                put("category", category)
                put("split_type", "equal")
                put("currency", "INR")
                put("expense_type", "voice_assistant")
                put("date", isoDate)
                put("created_at", isoDate)
            }
            OutputStreamWriter(conn.outputStream).use { it.write(payload.toString()) }
            val ok = conn.responseCode in 200..201
            conn.disconnect()
            if (ok) {
                insertEqualSplits(userId, expenseId, tripId, amountPaise)
            }
            ok
        } catch (_: Exception) {
            false
        }
    }

    private fun insertEqualSplits(userId: String, expenseId: String, tripId: String, totalAmountPaise: Long) {
        try {
            val membersConn = (URL("$SUPABASE_REST_URL/trip_members?select=id,profile_id&trip_id=eq.$tripId")
                .openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                connectTimeout = 5000
                readTimeout = 5000
            }
            if (membersConn.responseCode != 200) {
                membersConn.disconnect()
                return
            }
            val body = BufferedReader(InputStreamReader(membersConn.inputStream)).use { it.readText() }
            membersConn.disconnect()

            val membersArr = JSONArray(body)
            if (membersArr.length() == 0) return

            val baseShare = totalAmountPaise / membersArr.length()
            val remainder = totalAmountPaise % membersArr.length()
            val splitsPayload = JSONArray()

            for (i in 0 until membersArr.length()) {
                val mObj = membersArr.getJSONObject(i)
                val mId = mObj.optString("id")
                val pId = mObj.optString("profile_id", userId)
                val share = baseShare + if (i < remainder) 1L else 0L
                splitsPayload.put(JSONObject().apply {
                    put("id", UUID.randomUUID().toString())
                    put("expense_id", expenseId)
                    put("member_id", mId)
                    put("profile_id", if (pId.isEmpty() || pId == "null") userId else pId)
                    put("amount", share)
                    put("share_amount", share)
                    put("share_type", "equal")
                })
            }

            val splitsConn = (URL("$SUPABASE_REST_URL/expense_splits").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Prefer", "return=minimal")
                doOutput = true
                connectTimeout = 5000
                readTimeout = 5000
            }
            OutputStreamWriter(splitsConn.outputStream).use { it.write(splitsPayload.toString()) }
            splitsConn.responseCode
            splitsConn.disconnect()
        } catch (_: Exception) {}
    }

    override fun onDestroy() {
        super.onDestroy()
        executor.shutdown()
    }
}
