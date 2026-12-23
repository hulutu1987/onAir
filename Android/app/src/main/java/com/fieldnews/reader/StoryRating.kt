package com.fieldnews.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Locale

internal data class StoryRating(val average: Double, val count: Int, val mine: Int?) {
    val label get() = if (count == 0) "No ratings yet" else
        String.format(Locale.ENGLISH, "%.1f / 10 · %,d %s", average, count, if (count == 1) "rating" else "ratings")

    companion object {
        fun parse(raw: JSONObject?): StoryRating? {
            val count = raw?.opt("count") as? Number ?: return null
            if (count.toDouble() != count.toInt().toDouble() || count.toInt() < 0) return null
            val average = (raw.opt("average") as? Number)?.toDouble() ?: return null
            if (if (count.toInt() == 0) average != 0.0 else average !in 1.0..10.0) return null
            val mine = if (raw.isNull("mine")) null else {
                val n = raw.opt("mine") as? Number ?: return null
                if (n.toDouble() != n.toInt().toDouble() || n.toInt() !in 1..10 || count.toInt() == 0) return null
                n.toInt()
            }
            return StoryRating(average, count.toInt(), mine)
        }
    }
}

internal fun JSONObject.ownStory(reader: String) = reader.isNotBlank() &&
    listOf("author", "submittedBy", "forwardedBy").any { optJSONObject(it)?.str("id") == reader }

internal fun ratingBody(score: Int): JSONObject {
    require(score in 1..10)
    return JSONObject().put("score", score)
}

@Composable
internal fun RatingPanel(vm: NewsVM, story: JSONObject) {
    val reader = vm.me.str("id")
    val own = story.ownStory(reader)
    val canRate = !own && reader.isNotBlank() && vm.online && !vm.readOnly && story.eligible()
    val rating = StoryRating.parse(story.optJSONObject("rating")) ?: StoryRating(0.0, 0, null)
    var sending by remember(story.canonical(), reader) { mutableStateOf<Int?>(null) }
    var error by remember(story.canonical(), reader) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().testTag("article.rating").clip(RoundedCornerShape(18.dp))
        .background(Paper).padding(16.dp), verticalArrangement = Arrangement.spacedBy(11.dp)) {
        Text("Rate this story", color = Ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text(rating.label, color = Ink, fontSize = 15.sp, fontWeight = FontWeight.Medium)
        when {
            own -> SmallNote("Readers can rate your work. Your own stories are excluded.")
            !canRate -> SmallNote(if (story.eligible()) "Connect to onAir to rate this story." else "Ratings are unavailable for this story.")
            else -> {
                SmallNote("How useful was this report? Choose a score from 1 to 10.")
                Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (start in listOf(1, 6)) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (value in start until start + 5) {
                            val selected = rating.mine == value
                            Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(shape)
                                .background(if (selected) Signal else Color.White)
                                .border(1.dp, if (selected) Signal else Hairline, shape)
                                .testTag("article.rating.$value")
                                .semantics { contentDescription = "Rate $value out of 10" }
                                .selectable(selected, enabled = sending == null && !selected, role = Role.RadioButton) {
                                    sending = value
                                    error = false
                                    scope.launch {
                                        try { vm.rate(story, value) }
                                        catch (e: CancellationException) { throw e }
                                        catch (_: Exception) { error = true }
                                        finally { sending = null }
                                    }
                                }, contentAlignment = Alignment.Center) {
                                if (sending == value) CircularProgressIndicator(Modifier.size(20.dp), color = Signal, strokeWidth = 2.dp)
                                else Text(value.toString(), color = if (selected) Color.White else Ink, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
                if (error) Text("Couldn’t save your rating. Try again.", color = Signal, fontSize = 13.sp)
                SmallNote(rating.mine?.let { "Your rating · $it/10. Select another score to change it." }
                    ?: "One rating per reader. Scores help rank stories. Accuracy votes are separate.")
            }
        }
    }
}
