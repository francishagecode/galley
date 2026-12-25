package com.francishage.galley

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** "Quick note" among the system's quick settings: a note from anywhere, in one tap. */
class NoteTile : TileService() {
    override fun onStartListening() {
        qsTile?.apply {
            state = Tile.STATE_INACTIVE // it's a button, not a switch
            updateTile()
        }
    }

    override fun onClick() {
        if (isLocked) unlockAndRun(::openNote) else openNote()
    }

    @SuppressLint("StartActivityAndCollapseDeprecated")
    private fun openNote() {
        val intent = MainActivity.intentFor(this, MainActivity.ACTION_NOTE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startActivityAndCollapse(
                PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE),
            )
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
