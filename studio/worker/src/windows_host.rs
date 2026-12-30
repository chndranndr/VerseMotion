//! Small Win32 equivalents for the POSIX worker guarantees. The project does
//! not invoke taskkill, PowerShell, WMI, or any caller-controlled command line.
use std::{
    fs::File,
    io,
    mem::{size_of, zeroed},
    os::windows::{ffi::OsStrExt, io::AsRawHandle},
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    },
    System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        Threading::GetCurrentProcess,
    },
};

pub fn file_id(path: &Path) -> io::Result<(u32, u32, u32)> {
    let file = File::open(path)?;
    unsafe {
        let mut info: BY_HANDLE_FILE_INFORMATION = zeroed();
        if GetFileInformationByHandle(file.as_raw_handle(), &mut info) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow))
    }
}

pub fn free_bytes(dir: &Path) -> io::Result<u64> {
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0;
    unsafe {
        if GetDiskFreeSpaceExW(path.as_ptr(), &mut available, null_mut(), null_mut()) == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(available)
}

pub fn own_process_tree() -> io::Result<()> {
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() { return Err(io::Error::last_os_error()); }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job, JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0 || AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            let error = io::Error::last_os_error();
            CloseHandle(job);
            return Err(error);
        }
        // Deliberately retained (one non-inheritable handle for this process).
        // OS exit/termination closes it, reaping surviving descendants. Closing
        // it here would also kill the current process, the first job member.
        Ok(())
    }
}
