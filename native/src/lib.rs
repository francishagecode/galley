//! Exposes Galley's Typst engine to the Electron main process. The engine
//! does its work on threads of its own (see `galley_engine`) and settles each
//! call's promise from there, so neither the main process nor libuv's small
//! thread pool, which Node's file I/O also runs on, ever waits on a compile or
//! a page render.

use galley_engine::Engine;
use napi::bindgen_prelude::{Buffer, Object};
use napi::{Env, Error, Result};
use napi_derive::napi;

#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[napi(js_name = "Engine")]
pub struct JsEngine {
    engine: Engine,
}

#[napi]
impl JsEngine {
    #[napi(constructor)]
    pub fn new(user_agent: String) -> Self {
        Self {
            engine: Engine::new(&user_agent),
        }
    }

    /// Runs an engine command with JSON arguments; resolves to the JSON result.
    #[napi(ts_return_type = "Promise<string>")]
    pub fn invoke<'env>(
        &self,
        env: &'env Env,
        command: String,
        args: String,
    ) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.engine.invoke(
            command,
            args,
            Box::new(move |result| match result {
                Ok(json) => deferred.resolve(move |_| Ok(json)),
                Err(message) => deferred.reject(Error::from_reason(message)),
            }),
        );
        Ok(promise)
    }

    /// Compiles, and resolves to what the page editor needs of the result.
    #[napi(ts_return_type = "Promise<Buffer>")]
    pub fn live<'env>(&self, env: &'env Env, args: String) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.engine.live(
            args,
            Box::new(move |result| match result {
                Ok(bytes) => deferred.resolve(move |_| Ok(Buffer::from(bytes))),
                Err(message) => deferred.reject(Error::from_reason(message)),
            }),
        );
        Ok(promise)
    }

    /// A page of a recent compile, for the page editor.
    #[napi(ts_return_type = "Promise<Buffer>")]
    pub fn page_view<'env>(&self, env: &'env Env, args: String) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.engine.page_view(
            args,
            Box::new(move |result| match result {
                Ok(bytes) => deferred.resolve(move |_| Ok(Buffer::from(bytes))),
                Err(message) => deferred.reject(Error::from_reason(message)),
            }),
        );
        Ok(promise)
    }

    /// Rasterizes a preview page named `<hash>-<width>.png`; resolves to null
    /// when the page isn't from a recent compile.
    #[napi(ts_return_type = "Promise<Buffer | null>")]
    pub fn page_png<'env>(&self, env: &'env Env, name: String) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.engine.page_png(
            name,
            Box::new(move |png| deferred.resolve(move |_| Ok(png.map(Buffer::from)))),
        );
        Ok(promise)
    }

    /// Renders the image file at `path` as a PNG thumbnail at most `size`
    /// pixels on its longer side; resolves to null when it isn't an image.
    #[napi(ts_return_type = "Promise<Buffer | null>")]
    pub fn asset_png<'env>(&self, env: &'env Env, path: String, size: u32) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        self.engine.asset_png(
            path,
            size,
            Box::new(move |png| deferred.resolve(move |_| Ok(png.map(Buffer::from)))),
        );
        Ok(promise)
    }
}
