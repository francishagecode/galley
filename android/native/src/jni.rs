//! What the Kotlin app calls (see `Native` in Native.kt). Text goes across as
//! UTF-8 in byte arrays: Java's own strings would be converted on the way.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr::null_mut;
use std::sync::OnceLock;
use std::time::Duration;

use jni_sys::{jbyteArray, jclass, jint, JNIEnv};

use crate::App;

static APP: OnceLock<App> = OnceLock::new();

unsafe fn read(env: *mut JNIEnv, array: jbyteArray) -> Vec<u8> {
    let length = ((**env).v1_1.GetArrayLength)(env, array);
    let mut bytes = vec![0u8; length as usize];
    ((**env).v1_1.GetByteArrayRegion)(env, array, 0, length, bytes.as_mut_ptr().cast());
    bytes
}

unsafe fn text(env: *mut JNIEnv, array: jbyteArray) -> String {
    String::from_utf8_lossy(&read(env, array)).into_owned()
}

/// `null` when there isn't the memory for it, with Java's exception for that.
unsafe fn write(env: *mut JNIEnv, bytes: &[u8]) -> jbyteArray {
    let Ok(length) = jint::try_from(bytes.len()) else {
        return null_mut();
    };
    let array = ((**env).v1_1.NewByteArray)(env, length);
    if !array.is_null() {
        ((**env).v1_1.SetByteArrayRegion)(env, array, 0, length, bytes.as_ptr().cast());
    }
    array
}

/// A panic that got to Java would end the app.
fn guarded<T>(fallback: T, work: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or(fallback)
}

/// `dirs`: see `Dirs`. Does nothing the second time.
#[no_mangle]
unsafe extern "system" fn Java_com_francishage_galley_Native_start(
    env: *mut JNIEnv,
    _: jclass,
    dirs: jbyteArray,
) {
    let dirs = read(env, dirs);
    guarded((), || {
        if let Ok(dirs) = serde_json::from_slice(&dirs) {
            APP.get_or_init(|| App::new(dirs));
        }
    });
}

#[no_mangle]
unsafe extern "system" fn Java_com_francishage_galley_Native_call(
    env: *mut JNIEnv,
    _: jclass,
    id: jint,
    command: jbyteArray,
    args: jbyteArray,
) {
    let (command, args) = (text(env, command), text(env, args));
    guarded((), || {
        if let Some(app) = APP.get() {
            app.call(id as u32, &command, &args);
        }
    });
}

#[no_mangle]
unsafe extern "system" fn Java_com_francishage_galley_Native_sync(
    env: *mut JNIEnv,
    _: jclass,
    command: jbyteArray,
    args: jbyteArray,
) -> jbyteArray {
    let (command, args) = (text(env, command), text(env, args));
    let crashed = || String::from(r#"{"error":"Something went wrong."}"#);
    let answer = guarded(None, || Some(APP.get()?.sync(&command, &args)));
    write(env, answer.unwrap_or_else(crashed).as_bytes())
}

/// Waits for messages for the page (for a minute at most).
#[no_mangle]
unsafe extern "system" fn Java_com_francishage_galley_Native_messages(
    env: *mut JNIEnv,
    _: jclass,
) -> jbyteArray {
    let messages = guarded(None, || Some(APP.get()?.messages(Duration::from_secs(60))));
    write(env, messages.unwrap_or_else(|| "[]".into()).as_bytes())
}

#[no_mangle]
unsafe extern "system" fn Java_com_francishage_galley_Native_picture(
    env: *mut JNIEnv,
    _: jclass,
    path: jbyteArray,
) -> jbyteArray {
    let path = text(env, path);
    match guarded(None, || APP.get()?.picture(&path)) {
        Some(png) => write(env, &png),
        None => null_mut(),
    }
}
