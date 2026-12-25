package com.francishage.galley

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.widget.RemoteViews

/** The bar for the home screen: a quick note, or a blank page. */
class WriteWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, R.layout.widget)
        fun opens(id: Int, action: String) = views.setOnClickPendingIntent(
            id,
            PendingIntent.getActivity(
                context,
                0,
                MainActivity.intentFor(context, action),
                PendingIntent.FLAG_IMMUTABLE,
            ),
        )
        opens(R.id.note, MainActivity.ACTION_NOTE)
        opens(R.id.page, MainActivity.ACTION_PAGE)
        manager.updateAppWidget(ids, views)
    }
}
